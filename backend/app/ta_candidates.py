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
    TASeedResult, TACandidate, TACandidateDraft, TACandidateIn, TADuplicateMatch,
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
    repo = _repo()
    if _find_duplicate(inp.email).match == "exact_email":
        existing = _repo().list_ta_candidates()
        hit = next((c for c in existing if c.email.lower() == inp.email.lower()), None)
        raise _dup_error("email", hit)
    cand = TACandidate(
        id=uuid.uuid4().hex[:12], code=f"CAN-{repo.next_ta_code()}", created_by=user,
        activity=[_activity("created", f"Candidate {inp.first_name} created", user)],
        **inp.model_dump(),
    )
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
    changed = [k for k, v in inp.model_dump().items() if getattr(cand, k, None) != v]
    for key, value in inp.model_dump().items():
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
    return _repo().list_ta_favorites(user)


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
        "starred": len(_repo().list_ta_favorites(user)),
        "with_resume": sum(1 for c in items if any(d.kind == "resume" for d in c.documents)),
        # Application-stage metrics will come from the Application Management module's API.
        "in_process": None, "rejected": None, "hired": None,
    }


# ------------------------------------------------------------------ demo data (local testing)

_DEMO: list[dict] = [
    {"first_name": "Rahul", "last_name": "Verma", "email": "rahul.verma@example.com", "phone": "+91 98765 43210",
     "location": "Pune", "current_company": "Acme Systems", "current_designation": "Senior Engineer",
     "total_experience_years": 6, "source": "linkedin", "skills": ["Python", "AWS", "Docker"],
     "gender": "male", "current_salary": 1800000, "expected_salary": 2400000, "notice_period_days": 60,
     "linkedin_url": "https://linkedin.com/in/rahul-verma-demo"},
    {"first_name": "Sneha", "last_name": "Rao", "email": "sneha.rao@example.com", "phone": "+91 90000 11111",
     "location": "Bengaluru", "current_company": "Beta Labs", "current_designation": "QA Lead",
     "total_experience_years": 8, "source": "naukri", "skills": ["Selenium", "Java", "API testing"],
     "gender": "female", "current_salary": 1500000, "expected_salary": 1700000, "notice_period_days": 30},
    {"first_name": "Amit", "last_name": "Kulkarni", "email": "amit.k@example.com", "phone": "+91 98220 33445",
     "location": "Mumbai", "current_company": "Gamma Cloud", "current_designation": "DevOps Engineer",
     "total_experience_years": 4, "source": "referral", "skills": ["Terraform", "AWS", "Kubernetes"],
     "gender": "male", "notice_period_days": 15},
    {"first_name": "Priya", "last_name": "Nair", "email": "priya.nair@example.com", "phone": "+91 99887 66554",
     "location": "Hyderabad", "current_company": "Delta Data", "current_designation": "Data Analyst",
     "total_experience_years": 3, "source": "indeed", "skills": ["SQL", "Power BI", "Python"],
     "gender": "female", "github_url": "https://github.com/priya-nair-demo"},
    {"first_name": "Vikas", "last_name": "Joshi", "email": "vikas.joshi@example.com", "phone": "+91 91234 56789",
     "location": "Pune", "current_company": "Epsilon Soft", "current_designation": "Frontend Developer",
     "total_experience_years": 5, "source": "website", "skills": ["React", "TypeScript", "Tailwind CSS"]},
    {"first_name": "Meera", "last_name": "Iyer", "email": "meera.iyer@example.com", "phone": "+91 98712 34567",
     "location": "Chennai", "current_company": "Zeta Health", "current_designation": "Backend Engineer",
     "total_experience_years": 7, "source": "agency", "skills": ["Go", "PostgreSQL", "Kafka"],
     "gender": "female", "expected_salary": 2600000},
    {"first_name": "Arjun", "last_name": "Patil", "email": "arjun.patil@example.com", "phone": "+91 97001 22334",
     "location": "Nashik", "current_company": "Eta Fintech", "current_designation": "Support Engineer",
     "total_experience_years": 2, "source": "walk_in", "skills": ["Linux", "Networking"]},
    {"first_name": "Kavya", "last_name": "Shetty", "email": "kavya.shetty@example.com", "phone": "+91 96655 88990",
     "location": "Remote", "current_company": "Theta AI", "current_designation": "ML Engineer",
     "total_experience_years": 9, "source": "linkedin", "skills": ["Python", "PyTorch", "MLOps"],
     "portfolio_url": "https://kavya-shetty.example.dev"},
]


def seed_demo(user: str) -> TASeedResult:
    """Idempotent demo data so HR can exercise list, search, stars and assignment flows locally."""
    existing = {c.email.lower() for c in _repo().list_ta_candidates()}
    created = 0
    for d in _DEMO:
        if d["email"].lower() in existing:
            continue
        cand = TACandidate(id=uuid.uuid4().hex[:12], code=f"CAN-{_repo().next_ta_code()}",
                           created_by=user, activity=[_activity("created", "Demo candidate created", "demo")],
                           **{**d, "alternate_phone": ""})
        _repo().create_ta_candidate(cand)
        created += 1
        if created <= 2:
            _repo().set_ta_favorite(user, cand.id, True, "demo favorite")
    return TASeedResult(created=created)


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
