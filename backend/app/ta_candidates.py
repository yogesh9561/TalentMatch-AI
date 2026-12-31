"""TA Candidate module services: person records for Talent Acquisition.

Separate from the screening pipeline (services.py): a TACandidate is a person that exists with or without
jobs or applications. The Application Management module (another developer) owns application records; this
module only stores candidates, resumes/notes/activity for them, and stars.
"""
from __future__ import annotations

import logging
import re
import time
import uuid
from typing import Optional

from fastapi import Request

from . import agents, services
from .errors import friendly_error
from .parsing import UnsupportedFile, extract_text
from .schemas import (
    TACandidate, TACandidateDraft, TACandidateIn, TADuplicateMatch,
)
from .services import ServiceError
from .storage import TADuplicateCandidate

log = logging.getLogger("ta.candidates")

SORTS = ("created", "name", "experience", "code")


def _repo():
    return services.repo()


def _blobs():
    return services.blobs()


def current_user(request: Request) -> str:
    """Auth identity for created_by / favorites. Falls back to 'local' when sign-in is off."""
    return getattr(request.state, "user", None) or "local"


def _digits(phone: str) -> str:
    return "".join(ch for ch in phone or "" if ch.isdigit())


# ------------------------------------------------------------------ duplicates (read-side checks)

def _find_duplicate(email: str = "", phone: str = "", name: str = "") -> TADuplicateMatch:
    """Exact email/phone matches and name-based possible matches, for warnings before saving."""
    all_ = _repo().list_ta_candidates()
    email, digits = (email or "").strip().lower(), _digits(phone or "")
    name_words = set((name or "").lower().split())
    for c in all_:
        if email and c.email.strip().lower() == email:
            return TADuplicateMatch(match="exact_email", candidate=c)
    if digits:
        for c in all_:
            if _digits(c.phone) == digits or _digits(c.alternate_phone) == digits:
                return TADuplicateMatch(match="exact_phone", candidate=c)
    if len(name_words) >= 1:
        for c in all_:
            theirs = set(f"{c.first_name} {c.last_name}".lower().split())
            overlap = name_words & theirs
            if overlap and len(overlap) >= min(2, len(name_words)):
                return TADuplicateMatch(match="possible", candidate=c)
    return TADuplicateMatch()


def check_duplicate(email: str = "", phone: str = "", name: str = "") -> TADuplicateMatch:
    return _find_duplicate(email, phone, name)


# ------------------------------------------------------------------ CRUD

def _activity(action: str, detail: str, user: str):
    from .schemas import CandidateActivity
    return CandidateActivity(id=uuid.uuid4().hex[:12], action=action, detail=detail[:400], performed_by=user,
                             created_at=time.time())


def _dup_error(kind: str, existing: Optional[TACandidate]) -> ServiceError:
    who = f" ({existing.code} – {existing.first_name} {existing.last_name}, {existing.email})" if existing else ""
    field = "email address" if kind == "email" else "phone number"
    return ServiceError(409, f"A candidate with this {field} already exists{who}. Open that record instead "
                             f"of creating a duplicate.")


def create_candidate(inp: TACandidateIn, user: str) -> TACandidate:
    from .schemas import CandidateDocument
    repo = _repo()
    if _find_duplicate(inp.email).match == "exact_email":
        existing = _repo().list_ta_candidates()
        hit = next((c for c in existing if c.email.lower() == inp.email.lower()), None)
        raise _dup_error("email", hit)
    digits = _digits(inp.phone) or _digits(inp.alternate_phone)
    if digits:
        existing = _repo().list_ta_candidates()
        hit = next((c for c in existing
                    if digits in (_digits(c.phone), _digits(c.alternate_phone))), None)
        if hit:
            raise _dup_error("phone", hit)
    resume = inp.resume
    if resume is None:
        raise ServiceError(422, "A resume file is required to create a candidate. Upload the candidate's "
                                "CV and try again.")
    _check_upload_key(resume.storage_key)
    cand = TACandidate(
        id=uuid.uuid4().hex[:12], code=f"CAN-{repo.next_ta_code()}", created_by=user,
        activity=[_activity("created", f"Candidate {inp.first_name} created", user)],
        **inp.model_dump(exclude={"resume"}),
    )
    cand.documents = [CandidateDocument(id=uuid.uuid4().hex[:12], name=resume.name,
                                        storage_key=resume.storage_key, file_type=resume.file_type,
                                        file_size=resume.file_size, kind="resume", uploaded_by=user)]
    cand.activity.append(_activity("resume_uploaded", f"{resume.name} ({resume.file_type or 'file'})", user))
    try:
        return repo.create_ta_candidate(cand)
    except TADuplicateCandidate as e:
        raise _dup_error(e.kind, e.existing) from e


def get_candidate(cand_id: str) -> TACandidate:
    cand = _repo().get_ta_candidate(cand_id)
    if not cand:
        raise ServiceError(404, "Candidate not found")
    return cand


def update_candidate(cand_id: str, inp: TACandidateIn, user: str) -> TACandidate:
    cand = get_candidate(cand_id)
    if inp.email.strip().lower() != cand.email.strip().lower():
        match = _find_duplicate(inp.email).match
        if match == "exact_email":
            raise _dup_error("email", None)
    data = inp.model_dump(exclude={"resume"})
    changed = [k for k, v in data.items() if getattr(cand, k, None) != v]
    for key, value in data.items():
        setattr(cand, key, value)
    cand.updated_at = time.time()
    cand.activity.append(_activity("updated", f"Updated fields: {', '.join(changed) or 'profile'}", user))
    try:
        _repo().put_ta_candidate(cand)
    except TADuplicateCandidate as e:
        raise _dup_error(e.kind, e.existing) from e
    return cand


# ------------------------------------------------------------------ documents / notes / favorites

_KEY_RE = re.compile(r"^uploads/[A-Za-z0-9/._-]+$")


def _check_upload_key(key: str) -> str:
    if not _KEY_RE.match(key) or ".." in key:
        raise ServiceError(400, "Invalid file reference")
    return key


def add_document(cand_id: str, name: str, storage_key: str, file_type: str, file_size: int, kind: str,
                 user: str) -> TACandidate:
    from .schemas import CandidateDocument
    cand = get_candidate(cand_id)
    _check_upload_key(storage_key)
    replaced = kind == "resume" and any(d.kind == "resume" for d in cand.documents)
    doc = CandidateDocument(id=uuid.uuid4().hex[:12], name=name, storage_key=storage_key, file_type=file_type,
                            file_size=file_size, kind=kind, uploaded_by=user)
    if kind == "resume":
        cand.documents = [d.model_copy(update={"kind": "other"}) if d.kind == "resume" else d
                          for d in cand.documents] + [doc]
        # keep exactly one current resume marker by kind: latest resume document is the resume
    else:
        cand.documents.append(doc)
    cand.updated_at = time.time()
    cand.activity.append(_activity("resume_replaced" if replaced else "resume_uploaded" if kind == "resume"
                                  else "document_added", f"{name} ({file_type or 'file'})", user))
    _repo().put_ta_candidate(cand)
    return cand


def find_document(cand_id: str, doc_id: str) -> tuple[TACandidate, object]:
    cand = get_candidate(cand_id)
    doc = next((d for d in cand.documents if d.id == doc_id), None)
    if not doc:
        raise ServiceError(404, "Document not found")
    return cand, doc


def add_note(cand_id: str, note: str, user: str) -> TACandidate:
    from .schemas import CandidateNote
    cand = get_candidate(cand_id)
    cand.notes.append(CandidateNote(id=uuid.uuid4().hex[:12], note=note, created_by=user))
    cand.activity.append(_activity("note_added", note[:80], user))
    _repo().put_ta_candidate(cand)
    return cand


def set_favorite(cand_id: str, starred: bool, user: str, note: str = "") -> None:
    cand = get_candidate(cand_id)
    cand.activity.append(_activity("starred" if starred else "unstarred",
                                   note or ("starred by HR" if starred else "removed from favorites"), user))
    _repo().put_ta_candidate(cand)
    _repo().set_ta_favorite(user, cand_id, starred, note)


def favorite_ids(user: str) -> list[str]:
    """Lets the list page show a filled star for candidates this HR user starred."""
    live = {c.id for c in _repo().list_ta_candidates()}
    return [cid for cid in _repo().list_ta_favorites(user) if cid in live]  # ignore stars of deleted people


def delete_candidate(cand_id: str, user: str) -> None:
    """Permanently remove a candidate record, their stars and their stored files."""
    cand = get_candidate(cand_id)
    if not _repo().delete_ta_candidate(cand_id):
        raise ServiceError(404, "Candidate not found")
    try:
        _repo().set_ta_favorite(user, cand_id, False)
    except Exception:  # noqa: BLE001 - record is already gone; a stale star is filtered out on read
        log.warning("couldn't clear favorite for deleted candidate %s", cand_id)
    for doc in cand.documents:
        try:
            _blobs().delete(doc.storage_key)
        except Exception:  # noqa: BLE001 - orphaned file is harmless; never fail the delete over it
            log.warning("couldn't delete file %s for candidate %s", doc.storage_key, cand_id)
    log.info("TA candidate %s (%s) deleted by %s", cand.code, cand_id, user)


# ------------------------------------------------------------------ listing / stats

def list_candidates(q: str = "", skill: str = "", source: str = "", location: str = "",
                    starred_ids: Optional[list[str]] = None, starred_only: bool = False,
                    min_exp: Optional[float] = None, max_exp: Optional[float] = None,
                    stage: str = "", sort: str = "created", page: int = 1, page_size: int = 20) -> dict:
    items = _repo().list_ta_candidates()
    if stage:
        # Pipeline stages (Rejected / Shortlisted / Interview / Offer / Hired …) live in the Application
        # Management module. Until its stage lookup is wired in, no candidate can match a stage filter.
        items = []
    q = (q or "").strip().lower()
    skill_l = (skill or "").strip().lower()
    favs = set(starred_ids or [])

    def keep(c: TACandidate) -> bool:
        if q:
            hay = " ".join([c.code, c.first_name, c.last_name, c.email, c.phone, c.current_company]).lower()
            if q not in hay:
                return False
        if skill_l and not any(skill_l in s.lower() for s in c.skills):
            return False
        if source and c.source != source:
            return False
        if location and location.lower() not in c.location.lower():
            return False
        if starred_only and c.id not in favs:
            return False
        if min_exp is not None and (c.total_experience_years or 0) < min_exp:
            return False
        if max_exp is not None and (c.total_experience_years or 0) > max_exp:
            return False
        return True

    rows = [c for c in items if keep(c)]
    if sort == "name":
        rows.sort(key=lambda c: f"{c.first_name} {c.last_name}".lower())
    elif sort == "experience":
        rows.sort(key=lambda c: c.total_experience_years or 0, reverse=True)
    elif sort == "code":
        rows.sort(key=lambda c: c.code)
    else:
        rows.sort(key=lambda c: c.created_at, reverse=True)
    page = max(1, page)
    page_size = min(max(1, page_size), 100)
    start = (page - 1) * page_size
    return {"items": rows[start:start + page_size], "total": len(rows), "page": page, "page_size": page_size}


def dashboard_stats(user: str) -> dict:
    items = _repo().list_ta_candidates()
    week = time.time() - 7 * 86400
    return {
        "total": len(items),
        "new_this_week": sum(1 for c in items if c.created_at >= week),
        "starred": len({c.id for c in items} & set(_repo().list_ta_favorites(user))),
        # Application-stage metrics will come from the Application Management module's API.
        "in_process": None, "rejected": None, "hired": None,
    }


# ------------------------------------------------------------------ CV parsing (never saves)

def parse_cv(cv_key: str) -> dict:
    key = _check_upload_key(cv_key)
    try:
        data = _blobs().get(key)
    except FileNotFoundError:
        raise ServiceError(400, "The resume file couldn't be read. Was the upload completed?") from None
    name = key.rsplit("/", 1)[-1]
    try:
        text = extract_text(name, data)
    except UnsupportedFile as e:
        raise ServiceError(422, f"The resume couldn't be read ({e}). It may be corrupted, empty or a scanned "
                                "image. Enter the details manually.") from e
    except Exception as e:  # noqa: BLE001
        log.exception("CV text extraction failed")
        raise ServiceError(422, "The resume has no readable text (it may be a scanned image). "
                                "Enter the details manually.") from e
    if len(text.strip()) < 30:
        raise ServiceError(422, "The resume has no readable text (it may be a scanned image). "
                                "Enter the details manually.")
    try:
        draft: TACandidateDraft = agents.run_candidate_draft_agent(text)
    except Exception as e:  # noqa: BLE001
        log.exception("CV draft agent failed")
        raise ServiceError(502, f"{friendly_error(e)} You can also enter the candidate's details manually.") from e
    duplicate = TADuplicateMatch()
    if draft.email or draft.phone:
        duplicate = _find_duplicate(draft.email, draft.phone, f"{draft.first_name} {draft.last_name}")
    return {"draft": draft, "duplicate": duplicate,
            "source_key": key, "source_name": name}


# ------------------------------------------------------------------ Application module hand-offs (stubs)

def candidate_applications(cand_id: str) -> dict:
    """Applications live in the Application Management module; until its API is wired in we say so."""
    get_candidate(cand_id)
    return {"items": [], "message": "The Application Management module is not connected yet."}


def bulk_assign(job_id: str, candidate_ids: list[str]) -> None:
    """Bulk assignment is owned by Application Management; refuse rather than writing applications here."""
    for cid in candidate_ids:
        get_candidate(cid)
    raise ServiceError(501, "Bulk assignment will call the Application Management API. That module is not "
                            "connected yet.")
