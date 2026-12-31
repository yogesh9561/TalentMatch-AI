"""Persistence for job roles, screenings and files.

Two interchangeable backends:
  - Local:  roles in a JSON file, screenings in memory, files on disk.
  - AWS:    DynamoDB (roles + screenings) and S3 (uploaded files + generated reports).

DynamoDB layout
  Roles table       PK id                      attrs: title, data (JSON of JobRole)
  Screenings table  PK pk="JOB#<id>", SK="META"           job metadata + counters
                    PK pk="JOB#<id>", SK="CAND#<cand_id>"  one item per resume
                    PK pk="JOB#<id>", SK="GH#<cand_id>"    optional GitHub analysis (report in S3 too)
"""
from __future__ import annotations

import json
import logging
import secrets
import threading
import time
from decimal import Decimal
from pathlib import Path
from typing import Optional, Protocol

from boto3.dynamodb.conditions import Key

from .aws import client, table
from .config import settings
from .schemas import (
    CandidateReport, GithubRecord, JobProfile, JobRole, JobState, LibraryCandidate, RuleSet, ScreeningPolicy,
    TACandidate,
)

log = logging.getLogger("storage")

FINAL = ("done", "error")
class CandidateBusy(Exception):
    """Candidate is still being processed and can't be deleted yet."""


class TADuplicateCandidate(Exception):
    """Email/phone uniqueness was violated; carries the existing record for the API's 409 body."""

    def __init__(self, kind: str, existing: TACandidate):
        self.kind, self.existing = kind, existing
        super().__init__(f"{kind} already exists")


class Repo(Protocol):
    def put_role(self, role: JobRole) -> None: ...
    def get_role(self, role_id: str) -> Optional[JobRole]: ...
    def list_roles(self) -> list[JobRole]: ...
    def delete_role(self, role_id: str) -> bool: ...

    def create_job(self, job: JobState, source: dict) -> None: ...
    def get_job(self, job_id: str) -> Optional[JobState]: ...
    def get_source(self, job_id: str) -> dict: ...
    def get_profile(self, job_id: str) -> Optional[JobProfile]: ...
    def get_job_policy(self, job_id: str) -> Optional[ScreeningPolicy]: ...
    def get_candidate(self, job_id: str, cand_id: str) -> Optional[CandidateReport]: ...
    def set_profile(self, job_id: str, profile: JobProfile) -> None: ...
    def fail_job(self, job_id: str, error: str) -> None: ...
    def update_candidate(self, job_id: str, cand: CandidateReport) -> None: ...
    def finalize_candidate(self, job_id: str, cand: CandidateReport) -> bool: ...

    # Optional GitHub analysis, one record per candidate (absent = no GitHub URL in the resume)
    def put_github(self, rec: GithubRecord) -> None: ...
    def get_github(self, job_id: str, cand_id: str) -> Optional[GithubRecord]: ...
    def delete_github(self, job_id: str, cand_id: str) -> None: ...

    # HR screening policy (one JSON document; absent = defaults)
    def get_policy(self) -> Optional[str]: ...
    def put_policy(self, data: str) -> None: ...

    # Named, saved rule sets (screening policies HR can pick per screening)
    def put_rule_set(self, rs: RuleSet) -> None: ...
    def get_rule_set(self, rs_id: str) -> Optional[RuleSet]: ...
    def list_rule_sets(self) -> list[RuleSet]: ...
    def delete_rule_set(self, rs_id: str) -> bool: ...

    # ---- TA Candidate module (person records; separate from the screening entities above) ----
    def create_ta_candidate(self, cand: TACandidate) -> TACandidate: ...
    def put_ta_candidate(self, cand: TACandidate) -> None: ...
    def get_ta_candidate(self, cand_id: str) -> Optional[TACandidate]: ...
    def list_ta_candidates(self) -> list[TACandidate]: ...
    def next_ta_code(self) -> int: ...
    def set_ta_favorite(self, user: str, cand_id: str, starred: bool, note: str = "") -> None: ...
    def list_ta_favorites(self, user: str) -> list[str]: ...
    def delete_ta_candidate(self, cand_id: str) -> bool: ...


class Blobs(Protocol):
    def presign_put(self, key: str, content_type: str, size: int) -> tuple[str, dict[str, str]]: ...
    def get(self, key: str) -> bytes: ...
    def put(self, key: str, data: bytes, content_type: str) -> None: ...
    def delete(self, key: str) -> None: ...
    def download_url(self, key: str, filename: str) -> Optional[str]: ...


# ======================================================================================
# Local backend
# ======================================================================================

class LocalRepo:
    def __init__(self, data_dir: Path):
        self._lock = threading.RLock()
        self._roles_file = data_dir / "roles.json"
        data_dir.mkdir(parents=True, exist_ok=True)
        self._roles: dict[str, JobRole] = {}
        if self._roles_file.exists():
            raw = json.loads(self._roles_file.read_text() or "[]")
            self._roles = {r["id"]: JobRole.model_validate(r) for r in raw}
        self._rule_sets_file = data_dir / "rule_sets.json"
        self._rule_sets: dict[str, RuleSet] = {}
        if self._rule_sets_file.exists():
            raw = json.loads(self._rule_sets_file.read_text() or "[]")
            self._rule_sets = {r["id"]: RuleSet.model_validate(r) for r in raw}
        self._ta_candidates: dict[str, TACandidate] = {}
        ta_file = data_dir / "ta_candidates.json"
        self._ta_candidates_file = ta_file
        if ta_file.exists():
            raw = json.loads(ta_file.read_text() or "[]")
            self._ta_candidates = {c["id"]: TACandidate.model_validate(c) for c in raw}
        self._ta_favorites: dict[tuple[str, str], dict] = {}
        fav_file = data_dir / "ta_favorites.json"
        self._ta_favorites_file = fav_file
        if fav_file.exists():
            raw = json.loads(fav_file.read_text() or "[]")
            self._ta_favorites = {(f["user"], f["candidate_id"]): f for f in raw}
        self._jobs: dict[str, JobState] = {}
        self._sources: dict[str, dict] = {}
        self._github: dict[tuple[str, str], GithubRecord] = {}

    def _save_roles(self) -> None:
        tmp = self._roles_file.with_suffix(".tmp")
        tmp.write_text(json.dumps([r.model_dump() for r in self._roles.values()], indent=1))
        tmp.replace(self._roles_file)

    # roles
    def put_role(self, role):
        with self._lock:
            self._roles[role.id] = role.model_copy(deep=True)
            self._save_roles()

    def get_role(self, role_id):
        with self._lock:
            r = self._roles.get(role_id)
            return r.model_copy(deep=True) if r else None

    def list_roles(self):
        with self._lock:
            return [r.model_copy(deep=True) for r in self._roles.values()]

    # screening policy
    def get_policy(self):
        with self._lock:
            f = self._roles_file.with_name("policy.json")
            return f.read_text() if f.exists() else None

    def put_policy(self, data):
        with self._lock:
            f = self._roles_file.with_name("policy.json")
            tmp = f.with_suffix(".tmp")
            tmp.write_text(data)
            tmp.replace(f)

    def delete_role(self, role_id):
        with self._lock:
            if self._roles.pop(role_id, None) is None:
                return False
            self._save_roles()
            return True

    # rule sets
    def _save_rule_sets(self) -> None:
        tmp = self._rule_sets_file.with_suffix(".tmp")
        tmp.write_text(json.dumps([r.model_dump() for r in self._rule_sets.values()], indent=1))
        tmp.replace(self._rule_sets_file)

    def put_rule_set(self, rs):
        with self._lock:
            self._rule_sets[rs.id] = rs.model_copy(deep=True)
            self._save_rule_sets()

    def get_rule_set(self, rs_id):
        with self._lock:
            r = self._rule_sets.get(rs_id)
            return r.model_copy(deep=True) if r else None

    def list_rule_sets(self):
        with self._lock:
            return [r.model_copy(deep=True) for r in self._rule_sets.values()]

    def delete_rule_set(self, rs_id):
        with self._lock:
            if self._rule_sets.pop(rs_id, None) is None:
                return False
            self._save_rule_sets()
            return True

    # TA candidates
    def _save_ta(self) -> None:
        tmp = self._ta_candidates_file.with_suffix(".tmp")
        tmp.write_text(json.dumps([c.model_dump() for c in self._ta_candidates.values()], indent=1))
        tmp.replace(self._ta_candidates_file)

    def _save_ta_favorites(self) -> None:
        tmp = self._ta_favorites_file.with_suffix(".tmp")
        tmp.write_text(json.dumps(list(self._ta_favorites.values()), indent=1))
        tmp.replace(self._ta_favorites_file)

    @staticmethod
    def _norm_email(email: str) -> str:
        return email.strip().lower()

    @staticmethod
    def _norm_phone(phone: str) -> str:
        return "".join(ch for ch in phone if ch.isdigit())

    def _dup_check(self, cand: TACandidate, ignore_id: str = ""):
        ne, np_ = self._norm_email(cand.email), self._norm_phone(cand.phone)
        for other in self._ta_candidates.values():
            if other.id == ignore_id:
                continue
            if self._norm_email(other.email) == ne:
                raise TADuplicateCandidate("email", other)
            if np_ and np_ == self._norm_phone(other.phone):
                raise TADuplicateCandidate("phone", other)

    def create_ta_candidate(self, cand):
        with self._lock:
            self._dup_check(cand)
            self._ta_candidates[cand.id] = cand.model_copy(deep=True)
            self._save_ta()
            return cand.model_copy(deep=True)

    def put_ta_candidate(self, cand):
        with self._lock:
            self._dup_check(cand, ignore_id=cand.id)
            self._ta_candidates[cand.id] = cand.model_copy(deep=True)
            self._save_ta()

    def get_ta_candidate(self, cand_id):
        with self._lock:
            c = self._ta_candidates.get(cand_id)
            return c.model_copy(deep=True) if c else None

    def list_ta_candidates(self):
        with self._lock:
            return [c.model_copy(deep=True) for c in self._ta_candidates.values()]

    def next_ta_code(self):
        with self._lock:
            nums = [int(c.code.split("-")[-1]) for c in self._ta_candidates.values() if c.code.split("-")[-1].isdigit()]
            return (max(nums) + 1) if nums else 1001

    def set_ta_favorite(self, user, cand_id, starred, note=""):
        with self._lock:
            key = (user, cand_id)
            if starred:
                self._ta_favorites[key] = {"user": user, "candidate_id": cand_id,
                                           "starred_at": time.time(), "note": note}
            else:
                self._ta_favorites.pop(key, None)
            self._save_ta_favorites()

    def list_ta_favorites(self, user):
        with self._lock:
            return [cid for (u, cid) in self._ta_favorites if u == user]

    def delete_ta_candidate(self, cand_id):
        with self._lock:
            if self._ta_candidates.pop(cand_id, None) is None:
                return False
            for key in [k for k in self._ta_favorites if k[1] == cand_id]:
                del self._ta_favorites[key]
            self._save_ta()
            self._save_ta_favorites()
            return True

    # screenings
    def create_job(self, job, source):
        with self._lock:
            self._jobs[job.id] = job.model_copy(deep=True)
            self._sources[job.id] = dict(source)

    def get_job(self, job_id):
        with self._lock:
            j = self._jobs.get(job_id)
            return j.model_copy(deep=True) if j else None

    def get_source(self, job_id):
        with self._lock:
            return dict(self._sources.get(job_id, {}))

    def get_profile(self, job_id):
        with self._lock:
            j = self._jobs.get(job_id)
            return j.job_profile.model_copy(deep=True) if j and j.job_profile else None

    def get_job_policy(self, job_id):
        with self._lock:
            j = self._jobs.get(job_id)
            return j.policy.model_copy(deep=True) if j and j.policy else None

    def get_candidate(self, job_id, cand_id):
        with self._lock:
            j = self._jobs.get(job_id)
            c = next((c for c in j.candidates if c.id == cand_id), None) if j else None
            return c.model_copy(deep=True) if c else None

    def set_profile(self, job_id, profile):
        with self._lock:
            self._jobs[job_id].job_profile = profile

    def fail_job(self, job_id, error):
        with self._lock:
            j = self._jobs[job_id]
            j.status, j.error = "error", error

    def _replace(self, job_id, cand) -> bool:
        j = self._jobs[job_id]
        for i, c in enumerate(j.candidates):
            if c.id == cand.id:
                if c.status in FINAL:
                    return False
                j.candidates[i] = cand.model_copy(deep=True)
                return True
        return False

    def update_candidate(self, job_id, cand):
        with self._lock:
            self._replace(job_id, cand)

    def finalize_candidate(self, job_id, cand):
        with self._lock:
            if not self._replace(job_id, cand):
                return False
            j = self._jobs[job_id]
            j.completed += 1
            if j.completed >= j.total and j.status == "processing":
                j.status = "done"
            return True


    def list_candidates(self):
        with self._lock:
            return [
                LibraryCandidate(
                    job_id=j.id, job_status=j.status, role_id=j.role_id,
                    role_title=j.role_title or (j.job_profile.role_title if j.job_profile else ""),
                    created_at=j.created_at, candidate=c.model_copy(deep=True),
                )
                for j in self._jobs.values() for c in j.candidates
            ]
    def delete_candidate(self, job_id, cand_id):
        with self._lock:
            j = self._jobs.get(job_id)
            c = next((c for c in j.candidates if c.id == cand_id), None) if j else None
            if not c:
                return None
            if c.status in ("pending", "processing"):
                raise CandidateBusy()
            j.candidates.remove(c)
            j.total -= 1
            j.completed = max(0, j.completed - 1)
            if j.total <= 0:
                del self._jobs[job_id], self._sources[job_id]
            elif j.completed >= j.total and j.status == "processing":
                j.status = "done"
            return c

    # github
    def put_github(self, rec):
        with self._lock:
            self._github[(rec.job_id, rec.cand_id)] = rec.model_copy(deep=True)

    def get_github(self, job_id, cand_id):
        with self._lock:
            rec = self._github.get((job_id, cand_id))
            return rec.model_copy(deep=True) if rec else None

    def delete_github(self, job_id, cand_id):
        with self._lock:
            self._github.pop((job_id, cand_id), None)


class LocalBlobs:
    """Files on disk. Upload URLs point back at the API (/api/local-upload/...)."""

    def __init__(self, data_dir: Path):
        self.root = (data_dir / "blobs").resolve()
        self.root.mkdir(parents=True, exist_ok=True)
        self._issued: dict[str, tuple[int, float]] = {}  # key -> (max size, expiry)
        self._lock = threading.Lock()

    def _path(self, key: str) -> Path:
        p = (self.root / key).resolve()
        if not p.is_relative_to(self.root):
            raise ValueError("Invalid key")
        return p

    def presign_put(self, key, content_type, size):
        token = secrets.token_urlsafe(16)
        with self._lock:
            self._issued[f"{key}|{token}"] = (size, time.time() + 900)
        return f"/api/local-upload/{key}?token={token}", {"Content-Type": content_type}

    def accept_upload(self, key: str, token: str, data: bytes) -> None:
        with self._lock:
            entry = self._issued.pop(f"{key}|{token}", None)
        if not entry or entry[1] < time.time():
            raise PermissionError("Upload link is invalid or expired")
        if len(data) > max(entry[0], 1) or len(data) > settings.max_file_mb * 1024 * 1024:
            raise ValueError("File is larger than announced")
        self.put(key, data, "")

    def get(self, key):
        return self._path(key).read_bytes()

    def put(self, key, data, content_type):
        p = self._path(key)
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_bytes(data)

    def download_url(self, key, filename):
        return None  # served directly by the API
    def delete(self, key):
        self._path(key).unlink(missing_ok=True)


# ======================================================================================
# AWS backend
# ======================================================================================

def _dumps(model) -> str:
    return model.model_dump_json()


class DynamoRepo:
    def __init__(self, roles_table: str, screenings_table: str):
        self.roles = table(roles_table)
        self.scr = table(screenings_table)

    # roles
    def put_role(self, role):
        self.roles.put_item(Item={"id": role.id, "title": role.title, "data": _dumps(role)})

    def get_role(self, role_id):
        item = self.roles.get_item(Key={"id": role_id}, ConsistentRead=True).get("Item")
        return JobRole.model_validate_json(item["data"]) if item else None

    def list_roles(self):
        out, kwargs = [], {"ConsistentRead": True}
        while True:
            page = self.roles.scan(**kwargs)
            out += [JobRole.model_validate_json(i["data"]) for i in page.get("Items", [])]
            if "LastEvaluatedKey" not in page:
                return out
            kwargs["ExclusiveStartKey"] = page["LastEvaluatedKey"]

    # screening policy: one item in the screenings table (no TTL; the candidate-library scan ignores it)
    def get_policy(self):
        item = self.scr.get_item(Key={"pk": "CONFIG", "sk": "POLICY"}, ConsistentRead=True).get("Item")
        return item["data"] if item else None

    def put_policy(self, data):
        self.scr.put_item(Item={"pk": "CONFIG", "sk": "POLICY", "data": data, "updated_at": int(time.time())})

    def delete_role(self, role_id):
        res = self.roles.delete_item(Key={"id": role_id}, ReturnValues="ALL_OLD")
        return "Attributes" in res

    # rule sets: items in the screenings table under pk="CONFIG" (no TTL; the candidate-library scan ignores them)
    def put_rule_set(self, rs):
        self.scr.put_item(Item={"pk": "CONFIG", "sk": f"RULESET#{rs.id}", "name": rs.name, "data": _dumps(rs)})

    def get_rule_set(self, rs_id):
        item = self.scr.get_item(Key={"pk": "CONFIG", "sk": f"RULESET#{rs_id}"}, ConsistentRead=True).get("Item")
        return RuleSet.model_validate_json(item["data"]) if item else None

    def list_rule_sets(self):
        out, kwargs = [], {"KeyConditionExpression": Key("pk").eq("CONFIG") & Key("sk").begins_with("RULESET#"),
                           "ConsistentRead": True}
        while True:
            page = self.scr.query(**kwargs)
            out += [RuleSet.model_validate_json(i["data"]) for i in page.get("Items", [])]
            if "LastEvaluatedKey" not in page:
                return out
            kwargs["ExclusiveStartKey"] = page["LastEvaluatedKey"]

    def delete_rule_set(self, rs_id):
        res = self.scr.delete_item(Key={"pk": "CONFIG", "sk": f"RULESET#{rs_id}"}, ReturnValues="ALL_OLD")
        return "Attributes" in res

    # screenings
    @staticmethod
    def _pk(job_id: str) -> str:
        return f"JOB#{job_id}"

    def create_job(self, job, source):
        ttl = int(time.time()) + settings.screening_ttl_days * 86400 if settings.screening_ttl_days > 0 else None
        pk = self._pk(job.id)
        meta = {
            "pk": pk, "sk": "META", "status": job.status, "total": job.total, "completed": 0,
            "created_at": Decimal(str(round(job.created_at, 3))), "source": json.dumps(source),
        }
        if ttl:
            meta["ttl"] = ttl
        if job.role_id:
            meta |= {"role_id": job.role_id, "role_title": job.role_title or ""}
        if job.policy:
            meta |= {"policy": _dumps(job.policy), "rule_set_id": job.rule_set_id or "",
                     "rule_set_name": job.rule_set_name or ""}
        if job.job_profile:
            meta["profile"] = _dumps(job.job_profile)
        with self.scr.batch_writer() as bw:
            bw.put_item(Item=meta)
            for c in job.candidates:
                item = {"pk": pk, "sk": f"CAND#{c.id}", "status": c.status, "data": _dumps(c)}
                if ttl:
                    item["ttl"] = ttl
                bw.put_item(Item=item)

    def _query_all(self, job_id: str) -> list[dict]:
        items, kwargs = [], {"KeyConditionExpression": Key("pk").eq(self._pk(job_id)), "ConsistentRead": True}
        while True:
            page = self.scr.query(**kwargs)
            items += page.get("Items", [])
            if "LastEvaluatedKey" not in page:
                return items
            kwargs["ExclusiveStartKey"] = page["LastEvaluatedKey"]

    def get_job(self, job_id):
        items = self._query_all(job_id)
        meta = next((i for i in items if i["sk"] == "META"), None)
        if not meta:
            return None
        cands = []
        for i in items:
            if i["sk"].startswith("CAND#"):
                c = CandidateReport.model_validate_json(i["data"])
                c.status = i["status"]
                cands.append(c)
        cands.sort(key=lambda c: c.index)
        return JobState(
            id=job_id,
            created_at=float(meta["created_at"]),
            status=meta["status"],
            error=meta.get("error"),
            total=int(meta["total"]),
            completed=int(meta["completed"]),
            role_id=meta.get("role_id"),
            role_title=meta.get("role_title"),
            rule_set_id=meta.get("rule_set_id") or None,
            rule_set_name=meta.get("rule_set_name") or None,
            policy=ScreeningPolicy.model_validate_json(meta["policy"]) if meta.get("policy") else None,
            job_profile=JobProfile.model_validate_json(meta["profile"]) if meta.get("profile") else None,
            candidates=cands,
        )

    def get_source(self, job_id):
        item = self.scr.get_item(
            Key={"pk": self._pk(job_id), "sk": "META"}, ConsistentRead=True,
            ProjectionExpression="#src", ExpressionAttributeNames={"#src": "source"},
        ).get("Item")
        return json.loads(item["source"]) if item and item.get("source") else {}

    def get_profile(self, job_id):
        item = self.scr.get_item(
            Key={"pk": self._pk(job_id), "sk": "META"}, ConsistentRead=True, ProjectionExpression="profile"
        ).get("Item")
        return JobProfile.model_validate_json(item["profile"]) if item and item.get("profile") else None

    def get_job_policy(self, job_id):
        item = self.scr.get_item(
            Key={"pk": self._pk(job_id), "sk": "META"}, ConsistentRead=True, ProjectionExpression="policy"
        ).get("Item")
        return ScreeningPolicy.model_validate_json(item["policy"]) if item and item.get("policy") else None

    def get_candidate(self, job_id, cand_id):
        item = self.scr.get_item(Key={"pk": self._pk(job_id), "sk": f"CAND#{cand_id}"}, ConsistentRead=True).get("Item")
        if not item:
            return None
        c = CandidateReport.model_validate_json(item["data"])
        c.status = item["status"]
        return c

    def set_profile(self, job_id, profile):
        self.scr.update_item(
            Key={"pk": self._pk(job_id), "sk": "META"},
            UpdateExpression="SET profile = :p",
            ExpressionAttributeValues={":p": _dumps(profile)},
        )

    def fail_job(self, job_id, error):
        self.scr.update_item(
            Key={"pk": self._pk(job_id), "sk": "META"},
            UpdateExpression="SET #s = :e, #err = :m",
            ExpressionAttributeNames={"#s": "status", "#err": "error"},
            ExpressionAttributeValues={":e": "error", ":m": error},
        )

    def _write_candidate(self, job_id, cand) -> bool:
        """Write candidate unless it is already final. Returns False if it was."""
        try:
            self.scr.update_item(
                Key={"pk": self._pk(job_id), "sk": f"CAND#{cand.id}"},
                UpdateExpression="SET #s = :s, #d = :d",
                ConditionExpression="#s IN (:pending, :processing)",
                ExpressionAttributeNames={"#s": "status", "#d": "data"},
                ExpressionAttributeValues={
                    ":s": cand.status, ":d": _dumps(cand), ":pending": "pending", ":processing": "processing",
                },
            )
            return True
        except self.scr.meta.client.exceptions.ConditionalCheckFailedException:
            return False

    def update_candidate(self, job_id, cand):
        self._write_candidate(job_id, cand)

    def finalize_candidate(self, job_id, cand):
        # Conditional write makes SQS redeliveries idempotent: a candidate is counted once.
        if not self._write_candidate(job_id, cand):
            return False
        meta = self.scr.update_item(
            Key={"pk": self._pk(job_id), "sk": "META"},
            UpdateExpression="ADD completed :one",
            ExpressionAttributeValues={":one": 1},
            ReturnValues="ALL_NEW",
        )["Attributes"]
        if int(meta["completed"]) >= int(meta["total"]):
            try:
                self.scr.update_item(
                    Key={"pk": self._pk(job_id), "sk": "META"},
                    UpdateExpression="SET #s = :done",
                    ConditionExpression="#s = :processing",
                    ExpressionAttributeNames={"#s": "status"},
                    ExpressionAttributeValues={":done": "done", ":processing": "processing"},
                )
            except self.scr.meta.client.exceptions.ConditionalCheckFailedException:
                pass
        return True


    def list_candidates(self):
        """Full scan: fine for an HR-sized library; swap for a GSI if it ever grows large."""
        items, kwargs = [], {}
        while True:
            page = self.scr.scan(**kwargs)
            items += page.get("Items", [])
            if "LastEvaluatedKey" not in page:
                break
            kwargs["ExclusiveStartKey"] = page["LastEvaluatedKey"]
        metas = {i["pk"]: i for i in items if i["sk"] == "META"}
        out = []
        for i in items:
            meta = metas.get(i["pk"])
            if not i["sk"].startswith("CAND#") or not meta:
                continue
            c = CandidateReport.model_validate_json(i["data"])
            c.status = i["status"]
            profile_title = ""
            if not meta.get("role_title") and meta.get("profile"):
                profile_title = JobProfile.model_validate_json(meta["profile"]).role_title
            out.append(LibraryCandidate(
                job_id=i["pk"].removeprefix("JOB#"), job_status=meta["status"], role_id=meta.get("role_id"),
                role_title=meta.get("role_title") or profile_title, created_at=float(meta["created_at"]), candidate=c,
            ))
        return out
    def delete_candidate(self, job_id, cand_id):
        key = {"pk": self._pk(job_id), "sk": f"CAND#{cand_id}"}
        item = self.scr.get_item(Key=key, ConsistentRead=True).get("Item")
        if not item:
            return None
        if item["status"] in ("pending", "processing"):
            raise CandidateBusy()
        cand = CandidateReport.model_validate_json(item["data"])
        # Conditional delete so two concurrent deletes can't both decrement the counters.
        try:
            self.scr.delete_item(
                Key=key, ConditionExpression="attribute_exists(pk) AND #s IN (:done, :error)",
                ExpressionAttributeNames={"#s": "status"}, ExpressionAttributeValues={":done": "done", ":error": "error"},
            )
        except self.scr.meta.client.exceptions.ConditionalCheckFailedException:
            return None
        meta_key = {"pk": key["pk"], "sk": "META"}
        meta = self.scr.update_item(
            Key=meta_key, UpdateExpression="ADD #t :neg, completed :neg",
            ExpressionAttributeNames={"#t": "total"}, ExpressionAttributeValues={":neg": -1}, ReturnValues="ALL_NEW",
        )["Attributes"]
        if int(meta["total"]) <= 0:
            self.scr.delete_item(Key=meta_key)
        elif int(meta["completed"]) >= int(meta["total"]) and meta["status"] == "processing":
            self.scr.update_item(
                Key=meta_key, UpdateExpression="SET #s = :done", ExpressionAttributeNames={"#s": "status"},
                ExpressionAttributeValues={":done": "done"},
            )
        return cand

    # github
    def put_github(self, rec):
        item = {"pk": self._pk(rec.job_id), "sk": f"GH#{rec.cand_id}", "status": rec.status,
                "username": rec.username, "pdf_key": rec.pdf_key, "json_key": rec.json_key,
                "generated_at": Decimal(str(round(rec.updated_at, 3))), "data": _dumps(rec)}
        if settings.screening_ttl_days > 0:
            item["ttl"] = int(time.time()) + settings.screening_ttl_days * 86400
        self.scr.put_item(Item=item)

    def get_github(self, job_id, cand_id):
        item = self.scr.get_item(Key={"pk": self._pk(job_id), "sk": f"GH#{cand_id}"}, ConsistentRead=True).get("Item")
        return GithubRecord.model_validate_json(item["data"]) if item else None

    def delete_github(self, job_id, cand_id):
        self.scr.delete_item(Key={"pk": self._pk(job_id), "sk": f"GH#{cand_id}"})

    # ---- TA candidates (person records) ----
    # Layout in the screenings table:
    #   pk="CAND#<id>",         sk="META"          one item per candidate (full record JSON in "data")
    #   pk="CAND#EMAIL#<...>", sk="OWNER"         uniqueness guard: one candidate per email
    #   pk="CAND#PHONE#<...>", sk="OWNER"         uniqueness guard for phone
    #   pk="CONFIG",            sk="TACODE"       atomic CAN-<n> counter
    #   pk="FAV#<user>",        sk="CAND#<id>"    per-HR-user star

    @staticmethod
    def _email_key(email: str) -> str:
        return f"CAND#EMAIL#{email.strip().lower()}"

    @staticmethod
    def _phone_key(phone: str) -> str:
        digits = "".join(ch for ch in phone if ch.isdigit())
        return f"CAND#PHONE#{digits}" if digits else ""

    def _owner_candidate(self, pk: str) -> TACandidate | None:
        item = self.scr.get_item(Key={"pk": pk, "sk": "OWNER"}, ConsistentRead=True).get("Item")
        if not item:
            return None
        return self.get_ta_candidate(item["cand_id"])

    def _claim_unique(self, pk: str, cand: TACandidate) -> None:
        """Conditionally claim an email/phone owner slot; raises with the existing record on conflict."""
        try:
            self.scr.put_item(
                Item={"pk": pk, "sk": "OWNER", "cand_id": cand.id},
                ConditionExpression="attribute_not_exists(pk)",
            )
        except self.scr.meta.client.exceptions.ConditionalCheckFailedException:
            existing = self._owner_candidate(pk)
            kind = "email" if pk.startswith("CAND#EMAIL#") else "phone"
            raise TADuplicateCandidate(kind, existing) from None

    def _release_unique(self, pk: str, cand_id: str) -> None:
        if not pk:
            return
        try:
            self.scr.delete_item(Key={"pk": pk, "sk": "OWNER"}, ConditionExpression="cand_id = :me",
                                 ExpressionAttributeValues={":me": cand_id})
        except self.scr.meta.client.exceptions.ConditionalCheckFailedException:
            pass  # slot already belongs to someone else; nothing to release

    def create_ta_candidate(self, cand):
        self._claim_unique(self._email_key(cand.email), cand)
        if self._phone_key(cand.phone):
            self._claim_unique(self._phone_key(cand.phone), cand)
        self.scr.put_item(Item={"pk": f"CAND#{cand.id}", "sk": "META", "data": _dumps(cand)})
        return cand

    def put_ta_candidate(self, cand):
        old = self.get_ta_candidate(cand.id)
        if not old:
            return
        if old.email.strip().lower() != cand.email.strip().lower():
            self._claim_unique(self._email_key(cand.email), cand)
            self._release_unique(self._email_key(old.email), cand.id)
        if self._phone_key(old.phone) != self._phone_key(cand.phone):
            if self._phone_key(cand.phone):
                self._claim_unique(self._phone_key(cand.phone), cand)
            self._release_unique(self._phone_key(old.phone), cand.id)
        self.scr.put_item(Item={"pk": f"CAND#{cand.id}", "sk": "META", "data": _dumps(cand)})

    def get_ta_candidate(self, cand_id):
        item = self.scr.get_item(Key={"pk": f"CAND#{cand_id}", "sk": "META"}, ConsistentRead=True).get("Item")
        return TACandidate.model_validate_json(item["data"]) if item else None

    def list_ta_candidates(self):
        out, kwargs = [], {"FilterExpression": "#s = :meta",
                           "ExpressionAttributeNames": {"#s": "sk"},
                           "ExpressionAttributeValues": {":meta": "META"}}
        while True:
            page = self.scr.scan(**kwargs)
            for i in page.get("Items", []):
                if i["pk"].startswith("CAND#") and not i["pk"].startswith("CAND#EMAIL#") \
                        and not i["pk"].startswith("CAND#PHONE#"):
                    out.append(TACandidate.model_validate_json(i["data"]))
            if "LastEvaluatedKey" not in page:
                return out
            kwargs["ExclusiveStartKey"] = page["LastEvaluatedKey"]

    def next_ta_code(self):
        res = self.scr.update_item(
            Key={"pk": "CONFIG", "sk": "TACODE"}, UpdateExpression="ADD #c :one",
            ExpressionAttributeNames={"#c": "counter"}, ExpressionAttributeValues={":one": 1},
            ReturnValues="ALL_NEW",
        )["Attributes"]
        return int(res.get("counter", 1001))

    def set_ta_favorite(self, user, cand_id, starred, note=""):
        key = {"pk": f"FAV#{user}", "sk": f"CAND#{cand_id}"}
        if starred:
            self.scr.put_item(Item={**key, "starred_at": Decimal(str(round(time.time(), 3))), "note": note})
        else:
            self.scr.delete_item(Key=key)

    def list_ta_favorites(self, user):
        out, kwargs = [], {"KeyConditionExpression": Key("pk").eq(f"FAV#{user}"), "ConsistentRead": True}
        while True:
            page = self.scr.query(**kwargs)
            out += [i["sk"].removeprefix("CAND#") for i in page.get("Items", [])]
            if "LastEvaluatedKey" not in page:
                return out
            kwargs["ExclusiveStartKey"] = page["LastEvaluatedKey"]

    def delete_ta_candidate(self, cand_id):
        old = self.get_ta_candidate(cand_id)
        if not old:
            return False
        self.scr.delete_item(Key={"pk": f"CAND#{cand_id}", "sk": "META"})
        # Free the email/phone so the same person can be added again later.
        self._release_unique(self._email_key(old.email), cand_id)
        self._release_unique(self._phone_key(old.phone), cand_id)
        return True


class S3Blobs:
    def __init__(self, bucket: str):
        self.bucket = bucket
        self.s3 = client("s3")

    def presign_put(self, key, content_type, size):
        url = self.s3.generate_presigned_url(
            "put_object",
            Params={"Bucket": self.bucket, "Key": key, "ContentType": content_type},
            ExpiresIn=900,
        )
        return url, {"Content-Type": content_type}

    def get(self, key):
        obj = self.s3.get_object(Bucket=self.bucket, Key=key)
        if obj["ContentLength"] > settings.max_file_mb * 1024 * 1024:
            raise ValueError(f"File is larger than {settings.max_file_mb} MB")
        return obj["Body"].read()

    def put(self, key, data, content_type):
        self.s3.put_object(Bucket=self.bucket, Key=key, Body=data, ContentType=content_type or "application/octet-stream")

    def delete(self, key):
        self.s3.delete_object(Bucket=self.bucket, Key=key)
    def download_url(self, key, filename):
        return self.s3.generate_presigned_url(
            "get_object",
            Params={
                "Bucket": self.bucket, "Key": key,
                "ResponseContentDisposition": f'attachment; filename="{filename}"',
            },
            ExpiresIn=300,
        )


# ======================================================================================

def ensure_local_resources() -> None:
    """Create tables / bucket in the local emulators (DynamoDB Local, MinIO). No-op against real AWS."""
    if settings.dynamodb_endpoint_url:
        from .aws import dynamodb_resource
        db = dynamodb_resource()
        existing = {t.name for t in db.tables.all()}
        for name, schema in ((settings.roles_table, [("id", "S")]), (settings.screenings_table, [("pk", "S"), ("sk", "S")])):
            if name and name not in existing:
                db.create_table(
                    TableName=name, BillingMode="PAY_PER_REQUEST",
                    AttributeDefinitions=[{"AttributeName": n, "AttributeType": t} for n, t in schema],
                    KeySchema=[{"AttributeName": n, "KeyType": "HASH" if i == 0 else "RANGE"} for i, (n, _) in enumerate(schema)],
                ).wait_until_exists()
    if settings.s3_endpoint_url and settings.uploads_bucket:
        s3 = client("s3")
        try:
            s3.head_bucket(Bucket=settings.uploads_bucket)
        except Exception:  # noqa: BLE001
            s3.create_bucket(Bucket=settings.uploads_bucket)
def make_repo() -> Repo:
    if settings.storage == "aws":
        ensure_local_resources()
        return DynamoRepo(settings.roles_table, settings.screenings_table)
    return LocalRepo(Path(settings.data_dir))


def make_blobs() -> Blobs:
    if settings.storage == "aws":
        return S3Blobs(settings.uploads_bucket)
    return LocalBlobs(Path(settings.data_dir))
