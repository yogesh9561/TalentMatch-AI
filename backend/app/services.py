"""Business logic shared by the API and the workers (local threads or AWS Lambda)."""
from __future__ import annotations

import json
import logging
import re
import time
import uuid
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from functools import lru_cache
from pathlib import PurePath
from typing import Callable, Optional

from . import github_reports, guardrails, observability, policy, scoring
from .agents import (
    run_briefing_agent, run_github_agent, run_jd_agent, run_matching_agent, run_report_agent, run_resume_agent,
)
from .aws import client
from .config import settings
from .errors import friendly_error, is_throttle  # noqa: F401  (re-exported: tests and workers import them from here)
from .github_tool import GithubError
from .parsing import UnsupportedFile, extract_links, extract_text, find_github_username, github_profile_url
from .schemas import (
    CandidateReport, GithubRecord, GithubView, InterviewBriefing, JobProfile, JobRole, JobState, LibraryCandidate, MatchResult,
    QualityFlag, ReportNarrative, ResumeProfile, RoleIn, RuleSet, RuleSetIn, ScreenRequest, ScreeningPolicy, UploadRequest,
    UploadTicket,
)
from .storage import CandidateBusy, make_blobs, make_repo

log = logging.getLogger("services")

ALLOWED_EXT = {".pdf": "application/pdf",
               ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
               ".txt": "text/plain"}


class ServiceError(Exception):
    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status, self.message = status, message


@lru_cache(maxsize=1)
def repo():
    return make_repo()


@lru_cache(maxsize=1)
def blobs():
    return make_blobs()


# ------------------------------------------------------------------ uploads

def _safe_name(name: str) -> str:
    stem = re.sub(r"[^A-Za-z0-9._-]+", "_", PurePath(name).name)
    stem = re.sub(r"\.{2,}", ".", stem).strip("._") or "file"   # "a..b.pdf" would be refused later as a path trick
    return stem[-120:]


def issue_uploads(req: UploadRequest) -> list[UploadTicket]:
    if len(req.files) > settings.max_resumes + 1:
        raise ServiceError(400, f"Maximum {settings.max_resumes} files per screening")
    limit = settings.max_file_mb * 1024 * 1024
    batch = f"uploads/{time.strftime('%Y/%m/%d')}/{uuid.uuid4().hex}"
    tickets = []
    for i, f in enumerate(req.files):
        ext = PurePath(f.name).suffix.lower()
        if ext not in ALLOWED_EXT:
            raise ServiceError(400, f"{f.name}: only PDF, DOCX or TXT files are supported")
        if f.size > limit:
            raise ServiceError(413, f"{f.name} is larger than {settings.max_file_mb} MB")
        key = f"{batch}/{i:03d}-{_safe_name(f.name)}"
        url, headers = blobs().presign_put(key, ALLOWED_EXT[ext], f.size)
        tickets.append(UploadTicket(name=f.name, key=key, url=url, headers=headers))
    return tickets


def _check_key(key: str) -> str:
    if not key.startswith("uploads/") or ".." in key:
        raise ServiceError(400, "Invalid file reference")
    return key


def _read_jd(jd_text: Optional[str], jd_key: Optional[str]) -> str:
    text = (jd_text or "").strip()
    if text:
        return text
    if jd_key:
        try:
            return extract_text(_check_key(jd_key), blobs().get(jd_key))
        except UnsupportedFile as e:
            raise ServiceError(400, f"Job description: {e}") from e
        except ServiceError:
            raise
        except Exception as e:  # noqa: BLE001
            log.exception("Reading JD file failed")
            raise ServiceError(400, "The job description file couldn't be read. Was the upload completed?") from e
    raise ServiceError(400, "Provide a job description")


# ------------------------------------------------------------------ roles

def check_profile(profile: JobProfile) -> JobProfile:
    """A job with no requirements can't be scored against, so refuse it instead of producing meaningless results."""
    if not profile.required_skills and not profile.must_haves:
        raise ServiceError(422, "No skills or requirements could be found in this job description. "
                                "Add what the role requires (skills, experience) and try again.")
    return profile


def _analyze(text: str):
    if len(text) < 30:
        raise ServiceError(400, "The job description is too short to analyze")
    try:
        profile = run_jd_agent(text)
    except Exception as e:  # noqa: BLE001
        log.exception("JD agent failed")
        raise ServiceError(502, friendly_error(e)) from e
    return check_profile(profile)


def list_roles() -> list[JobRole]:
    return sorted(repo().list_roles(), key=lambda r: r.updated_at, reverse=True)


def get_role(role_id: str) -> JobRole:
    role = repo().get_role(role_id)
    if not role:
        raise ServiceError(404, "Job role not found")
    return role


def create_role(inp: RoleIn) -> JobRole:
    text = _read_jd(inp.jd_text, inp.jd_key)
    role = JobRole(id=uuid.uuid4().hex[:12], title=inp.title.strip(), department=inp.department.strip(),
                   jd_text=text, profile=_analyze(text))
    repo().put_role(role)
    return role


def update_role(role_id: str, inp: RoleIn) -> JobRole:
    role = get_role(role_id)
    role.title, role.department = inp.title.strip(), inp.department.strip()
    if (inp.jd_text and inp.jd_text.strip() != role.jd_text) or inp.jd_key:
        role.jd_text = _read_jd(inp.jd_text, inp.jd_key)
        role.profile = _analyze(role.jd_text)  # JD Agent re-reads the changed description
    role.updated_at = time.time()
    repo().put_role(role)
    return role


def delete_role(role_id: str) -> None:
    if not repo().delete_role(role_id):
        raise ServiceError(404, "Job role not found")


# ------------------------------------------------------------------ rule sets (named, saved AI rules)

def _rule_set_out(rs: RuleSet) -> RuleSet:
    rs.summary = policy.describe(rs.policy)
    return rs


def _clean_rule_set_name(name: str) -> str:
    name = re.sub(r"\s+", " ", name or "").strip()
    if len(name) < 2:
        raise ServiceError(422, "Give the rule set a name (at least 2 characters)")
    return name


def _check_rule_set(inp: RuleSetIn, skip_id: Optional[str] = None) -> tuple[str, ScreeningPolicy]:
    name = _clean_rule_set_name(inp.name)
    if any(r.name.lower() == name.lower() and r.id != skip_id for r in repo().list_rule_sets()):
        raise ServiceError(409, f'A rule set named "{name}" already exists')
    try:
        return name, policy.validate(inp.policy)
    except policy.PolicyError as e:
        raise ServiceError(422, str(e)) from e


def list_rule_sets() -> list[RuleSet]:
    return [_rule_set_out(r) for r in sorted(repo().list_rule_sets(), key=lambda r: r.name.lower())]


def get_rule_set(rs_id: str) -> RuleSet:
    rs = repo().get_rule_set(rs_id)
    if not rs:
        raise ServiceError(404, "Rule set not found")
    return _rule_set_out(rs)


def create_rule_set(inp: RuleSetIn) -> RuleSet:
    name, pol = _check_rule_set(inp)
    rs = RuleSet(id=uuid.uuid4().hex[:12], name=name, policy=pol)
    repo().put_rule_set(rs)
    return _rule_set_out(rs)


def update_rule_set(rs_id: str, inp: RuleSetIn) -> RuleSet:
    rs = get_rule_set(rs_id)
    rs.name, rs.policy = _check_rule_set(inp, skip_id=rs_id)
    rs.updated_at = time.time()
    repo().put_rule_set(rs)
    return _rule_set_out(rs)


def delete_rule_set(rs_id: str) -> None:
    if not repo().delete_rule_set(rs_id):
        raise ServiceError(404, "Rule set not found")


# ------------------------------------------------------------------ screening

def start_screening(req: ScreenRequest) -> JobState:
    sources = sum(bool(x) for x in (req.role_id, (req.jd_text or "").strip(), req.jd_key))
    if sources != 1:
        raise ServiceError(400, "Choose one job description source: a saved role, pasted text, or a file")
    if len(req.resumes) > settings.max_resumes:
        raise ServiceError(400, f"Maximum {settings.max_resumes} resumes per screening")

    job = JobState(id=uuid.uuid4().hex, total=len(req.resumes))
    if req.rule_set_id:
        # Snapshot the rules now: editing or deleting the rule set later never changes this screening.
        rs = get_rule_set(req.rule_set_id)
        job.rule_set_id, job.rule_set_name, job.policy = rs.id, rs.name, rs.policy
    source: dict = {}
    if req.role_id:
        role = get_role(req.role_id)
        # Saved roles are already analyzed, so the JD Agent step is skipped entirely.
        job.role_id, job.role_title, job.job_profile = role.id, role.title, role.profile
    elif req.jd_key:
        source = {"jd_key": _check_key(req.jd_key)}
    else:
        source = {"jd_text": req.jd_text.strip()[:60000]}

    job.candidates = [
        CandidateReport(id=uuid.uuid4().hex[:8], filename=r.filename[:255], file_key=_check_key(r.key), index=i)
        for i, r in enumerate(req.resumes)
    ]
    repo().create_job(job, source)
    dispatcher().start(job.id)
    return job


def get_job(job_id: str) -> JobState:
    job = repo().get_job(job_id)
    if not job:
        raise ServiceError(404, "Screening not found")
    return job


# ------------------------------------------------------------------ candidate library
def _haystack(row: LibraryCandidate) -> str:
    c, r, m, n = row.candidate, row.candidate.resume, row.candidate.match, row.candidate.narrative
    parts = [row.role_title, c.filename, c.status]
    if r:
        parts += [r.candidate_name, r.email, r.phone, r.summary, *r.skills, *r.certifications, *r.projects,
                  *(f"{w.title} {w.company}" for w in r.work_experience),
                  *(f"{e.degree} {e.institution}" for e in r.education)]
    if m:
        parts += [m.match_level, *m.matched_skills, *m.missing_skills]
    if n:
        parts += [n.recommendation, n.candidate_summary]
    return " ".join(p for p in parts if p).lower()
def list_candidates(q: str = "", role: str = "", recommendation: str = "") -> list[LibraryCandidate]:
    """All screened candidates, newest screening first. `q` must match every word (any field)."""
    rows = repo().list_candidates()
    words = q.lower().split()
    if role:
        rows = [r for r in rows if r.role_id == role or r.role_title == role]
    if recommendation:
        rows = [r for r in rows if r.candidate.narrative and r.candidate.narrative.recommendation == recommendation]
    if words:
        rows = [r for r in rows if all(w in (h := _haystack(r)) for w in words)]
    rows.sort(key=lambda r: (-r.created_at, r.candidate.index))
    return rows
def delete_candidate(job_id: str, cand_id: str) -> None:
    """Remove a candidate's record and their stored resume file."""
    try:
        cand = repo().delete_candidate(job_id, cand_id)
    except CandidateBusy:
        raise ServiceError(409, "This candidate is still being screened. Try again when it finishes.") from None
    if not cand:
        raise ServiceError(404, "Candidate not found")
    _delete_github(job_id, cand_id)
    try:
        blobs().delete(_briefing_key(job_id, cand_id))
    except Exception:  # noqa: BLE001
        log.exception("Couldn't delete interview briefing for %s/%s", job_id, cand_id)
    shared = cand.file_key and any(
        row.candidate.file_key == cand.file_key for row in repo().list_candidates())
    if cand.file_key and not shared:
        try:
            blobs().delete(cand.file_key)
        except Exception:  # noqa: BLE001
            log.exception("Couldn't delete resume file %s", cand.file_key)
def resume_file(job_id: str, cand_id: str) -> tuple[CandidateReport, str]:
    cand = repo().get_candidate(job_id, cand_id)
    if not cand or not cand.file_key:
        raise ServiceError(404, "Resume not found")
    return cand, cand.file_key
def run_start(job_id: str) -> None:
    """Worker step 1: make sure the job has a JD profile, then fan out one task per resume."""
    token = observability.bind(job_id=job_id)
    try:
        _run_start(job_id)
    finally:
        observability.unbind(token)


def _run_start(job_id: str) -> None:
    r = repo()
    job = r.get_job(job_id)
    if not job or job.status != "processing":
        return
    observability.emit_metric("ScreeningStarted", 1)
    observability.emit_metric("ScreeningSize", job.total, "Count")
    if not job.job_profile:
        try:
            src = r.get_source(job_id)
            text = _read_jd(src.get("jd_text"), src.get("jd_key"))
            r.set_profile(job_id, check_profile(run_jd_agent(text)))
        except ServiceError as e:
            r.fail_job(job_id, e.message)
            return
        except Exception as e:  # noqa: BLE001
            log.exception("JD agent failed for job %s", job_id)
            r.fail_job(job_id, friendly_error(e))
            return
    dispatcher().enqueue(job_id, [c.id for c in job.candidates if c.status not in ("done", "error")])


@dataclass
class Analysis:
    resume: ResumeProfile
    match: MatchResult
    narrative: ReportNarrative
    flags: list[QualityFlag]


def analyze_resume(profile: JobProfile, text: str, on_stage: Callable[[str], None] = lambda _s: None,
                   pol: Optional[ScreeningPolicy] = None) -> Analysis:
    """Resume Agent -> checks -> Matching Agent -> checks -> Report Agent, for already extracted resume text.

    The single code path used by the workers and by the accuracy evaluation (backend/eval), so what is measured
    is exactly what runs in production.
    """
    injected = guardrails.detect_injection(text)
    flags = guardrails.text_flags(text, settings.max_chars_per_doc, injected)
    on_stage("resume")
    # The model gets a copy with instruction-like phrases neutralised; verification uses the original text.
    resume = run_resume_agent(guardrails.sanitize_for_model(text))
    flags += guardrails.clean_resume(resume, text)
    on_stage("matching")
    with policy.override(pol):  # a saved rule set (if the screening has one) steers matching, scoring and the report
        match = run_matching_agent(profile, resume, text)
        flags += _match_flags(match)
        on_stage("report")
        narrative = run_report_agent(profile, resume, match)
    return Analysis(resume, match, narrative, flags)


def _match_flags(match: MatchResult) -> list[QualityFlag]:
    margin = policy.current().scoring.borderline_margin
    flags: list[QualityFlag] = []
    unverified = [a for a in match.requirements if not a.verified]
    if unverified:
        must = any(a.kind == "must_have" for a in unverified)
        names = ", ".join(a.requirement for a in unverified[:4])
        flags.append(QualityFlag(
            code="claims_unverified", level="review" if must else "info",
            message=f"{len(unverified)} point(s) the AI credited could not be confirmed in the resume and were "
                    f"counted as not met: {names}."))
    listed = [a.requirement for a in match.requirements if not a.demonstrated]
    if listed:
        flags.append(QualityFlag(
            code="listed_only", message=f"{len(listed)} skill(s) appear only in a skills list, not in the work history, "
                                        f"so they earned partial credit: {', '.join(listed[:5])}."))
    if match.breakdown and match.breakdown.caps_applied:
        flags.append(QualityFlag(code="score_capped", message="Score limited: " + "; ".join(match.breakdown.caps_applied) + "."))
    bd = match.breakdown
    edge = scoring.nearest_boundary(match.match_score, margin=margin,
                                    cutoffs=bd.cutoffs if bd else None)
    if edge:
        flags.append(QualityFlag(
            code="borderline", message=f"Borderline result: the score is within {margin} points of the {edge} cut-off. "
                                       "A human check is worthwhile."))
    return flags


def run_candidate(job_id: str, cand_id: str, final_attempt: bool = True) -> None:
    """Worker step 2: Resume Agent -> Matching Agent -> Report Agent for one resume.

    Throttling errors are re-raised (so SQS retries) unless this is the final attempt.
    """
    token = observability.bind(job_id=job_id, cand_id=cand_id)
    started = time.perf_counter()
    try:
        outcome = _run_candidate(job_id, cand_id, final_attempt)
    except Exception:
        observability.emit_metric("CandidateOutcome", 1, Outcome="retry")
        raise
    finally:
        observability.unbind(token)
    if outcome:
        observability.emit_metric("CandidateOutcome", 1, Outcome=outcome)
        observability.emit_metric("CandidateDurationMs", round((time.perf_counter() - started) * 1000), "Milliseconds")


def _run_candidate(job_id: str, cand_id: str, final_attempt: bool) -> Optional[str]:
    r = repo()
    cand = r.get_candidate(job_id, cand_id)
    if not cand or cand.status in ("done", "error"):
        return None
    profile = r.get_profile(job_id)
    if not profile:
        raise RuntimeError(f"Job {job_id} has no profile yet")

    def stage(s):
        cand.status, cand.stage = "processing", s
        r.update_candidate(job_id, cand)

    try:
        stage("resume")
        data = blobs().get(cand.file_key)
        text = extract_text(cand.filename, data)
        cand.github_url = _github_url(cand.filename, data, text)
        result = analyze_resume(profile, text, stage, r.get_job_policy(job_id))
        cand.resume, cand.match, cand.narrative, cand.flags = result.resume, result.match, result.narrative, result.flags
        cand.status, cand.stage = "done", None
        for f in cand.flags:
            observability.emit_metric("QualityFlag", 1, Flag=f.code)
        observability.emit_metric("Recommendation", 1, Value=cand.narrative.recommendation)
    except UnsupportedFile as e:
        cand.status, cand.stage, cand.error = "error", None, str(e)
    except Exception as e:  # noqa: BLE001
        if is_throttle(e) and not final_attempt:
            observability.emit_metric("Throttled", 1)
            raise
        log.exception("Candidate %s/%s failed", job_id, cand_id)
        cand.status, cand.stage, cand.error = "error", None, friendly_error(e)
    finalized = r.finalize_candidate(job_id, cand)

    # Optional GitHub analysis runs only after the screening result is saved, so it can never change
    # the score, the recommendation or the candidate's status. Its failures are recorded, not raised.
    if finalized and cand.status == "done" and cand.github_url and settings.github_enabled:
        run_github_analysis(job_id, cand_id)
    return cand.status if finalized else None


# ------------------------------------------------------------------ GitHub analysis (optional)

GITHUB_STALE_S = 15 * 60  # a 'pending' record older than this means the worker died mid-analysis


def _github_url(filename: str, data: bytes, text: str) -> str:
    try:
        user = find_github_username(text, extract_links(filename, data))
    except Exception:  # noqa: BLE001 - never fail screening over link extraction
        log.warning("GitHub link extraction failed for %s", filename, exc_info=True)
        return ""
    return github_profile_url(user) if user else ""


def _github_keys(job_id: str, cand_id: str) -> tuple[str, str]:
    # Not under reports/ (that prefix expires after 7 days); removed with the candidate instead.
    base = f"github-reports/{job_id}/{cand_id}"
    return f"{base}.pdf", f"{base}.json"


def run_github_analysis(job_id: str, cand_id: str) -> None:
    """GitHub Analysis Agent for one candidate -> record in the repo + PDF/JSON in blob storage."""
    r = repo()
    cand = r.get_candidate(job_id, cand_id)
    if not cand or not cand.github_url:
        return
    username = cand.github_url.rstrip("/").rsplit("/", 1)[-1]
    rec = GithubRecord(job_id=job_id, cand_id=cand_id, username=username)
    try:
        r.put_github(rec)
        report = run_github_agent(username)
        rec.username, rec.report, rec.status = report.metrics.username, report, "done"
        name = (cand.resume.candidate_name if cand.resume else "") or cand.filename
        pdf_key, json_key = _github_keys(job_id, cand_id)
        try:
            blobs().put(pdf_key, github_reports.to_pdf(report, name), "application/pdf")
            blobs().put(json_key, github_reports.to_json(report, name, job_id, cand_id).encode(), "application/json")
            rec.pdf_key, rec.json_key = pdf_key, json_key
        except Exception:  # noqa: BLE001 - downloads regenerate from the stored report
            log.exception("Storing GitHub report files failed for %s/%s", job_id, cand_id)
    except GithubError as e:
        log.info("GitHub analysis for %s/%s: %s (%s)", job_id, cand_id, e.status, e)
        rec.status, rec.message = e.status, str(e)
    except Exception as e:  # noqa: BLE001
        log.exception("GitHub analysis failed for %s/%s", job_id, cand_id)
        rec.status, rec.message = "error", friendly_error(e)
    rec.updated_at = time.time()
    try:
        if not r.get_candidate(job_id, cand_id):  # deleted while we were analyzing: leave nothing behind
            _delete_github(job_id, cand_id)
            return
        r.put_github(rec)
    except Exception:  # noqa: BLE001
        log.exception("Saving GitHub analysis failed for %s/%s", job_id, cand_id)


def _candidate(job_id: str, cand_id: str) -> CandidateReport:
    cand = repo().get_candidate(job_id, cand_id)
    if not cand:
        raise ServiceError(404, "Candidate not found")
    return cand


def get_github(job_id: str, cand_id: str) -> GithubView:
    cand = _candidate(job_id, cand_id)
    if not cand.github_url:
        return GithubView(status="skipped")
    rec = repo().get_github(job_id, cand_id)
    if not rec:
        # URL found but analysis not started yet (candidate still screening) or disabled.
        busy = cand.status in ("pending", "processing")
        status = "pending" if busy and settings.github_enabled else "skipped"
        message = ("" if busy else "GitHub analysis hasn't run for this candidate yet") if settings.github_enabled \
            else "GitHub analysis is turned off"
        return GithubView(status=status, username=cand.github_url.rsplit("/", 1)[-1], profile_url=cand.github_url,
                          message=message)
    status, message = rec.status, rec.message
    if status == "pending" and time.time() - rec.updated_at > GITHUB_STALE_S:
        status, message = "error", "The GitHub analysis didn't finish. Try running it again."
    return GithubView(status=status, username=rec.username, profile_url=cand.github_url, message=message,
                      report=rec.report, updated_at=rec.updated_at)


def start_github_analysis(job_id: str, cand_id: str) -> GithubView:
    """Re-run (or first-run) the analysis on demand, e.g. after a rate limit."""
    if not settings.github_enabled:
        raise ServiceError(400, "GitHub analysis is turned off")
    cand = _candidate(job_id, cand_id)
    if cand.status != "done":
        raise ServiceError(409, "This candidate is still being screened. Try again when it finishes.")
    if not cand.github_url:
        raise ServiceError(400, "No GitHub profile was found in this resume")
    current = get_github(job_id, cand_id)
    if current.status == "pending" and current.updated_at:
        raise ServiceError(409, "The GitHub analysis is already running")
    rec = GithubRecord(job_id=job_id, cand_id=cand_id, username=current.username)
    repo().put_github(rec)
    dispatcher().github(job_id, cand_id)
    return GithubView(status="pending", username=rec.username, profile_url=cand.github_url, updated_at=rec.updated_at)


def github_report_file(job_id: str, cand_id: str, fmt: str) -> tuple[str, bytes | None, str]:
    """(storage key, bytes if regenerated, filename) for a candidate's GitHub report."""
    cand = _candidate(job_id, cand_id)
    rec = repo().get_github(job_id, cand_id)
    if not rec or rec.status != "done" or not rec.report:
        raise ServiceError(404, "No GitHub analysis report for this candidate")
    fname = f"github-report-{rec.username}.{fmt}"
    key = rec.pdf_key if fmt == "pdf" else rec.json_key
    if key:
        return key, None, fname
    name = (cand.resume.candidate_name if cand.resume else "") or cand.filename
    body = (github_reports.to_pdf(rec.report, name) if fmt == "pdf"
            else github_reports.to_json(rec.report, name, job_id, cand_id).encode())
    return _github_keys(job_id, cand_id)[0 if fmt == "pdf" else 1], body, fname


def _delete_github(job_id: str, cand_id: str) -> None:
    try:
        rec = repo().get_github(job_id, cand_id)
        if not rec:
            return
        for key in _github_keys(job_id, cand_id):
            blobs().delete(key)
        repo().delete_github(job_id, cand_id)
    except Exception:  # noqa: BLE001
        log.exception("Couldn't delete GitHub analysis for %s/%s", job_id, cand_id)


# ------------------------------------------------------------------ dispatch

class LocalDispatcher:
    """Runs workers in-process (development / single-server mode)."""

    def __init__(self):
        self._starts = ThreadPoolExecutor(max_workers=2, thread_name_prefix="start")
        self._pool = ThreadPoolExecutor(max_workers=settings.max_concurrency, thread_name_prefix="cand")

    def start(self, job_id):
        self._starts.submit(self._safe, run_start, job_id)

    def enqueue(self, job_id, cand_ids):
        for cid in cand_ids:
            self._pool.submit(self._safe, run_candidate, job_id, cid)

    def github(self, job_id, cand_id):
        self._pool.submit(self._safe, run_github_analysis, job_id, cand_id)

    @staticmethod
    def _safe(fn, *args):
        try:
            fn(*args)
        except Exception:  # noqa: BLE001
            log.exception("Background task failed")


class AwsDispatcher:
    """Start step runs in the worker Lambda (async invoke); each resume is an SQS message."""

    def start(self, job_id):
        client("lambda").invoke(
            FunctionName=settings.worker_function,
            InvocationType="Event",
            Payload=json.dumps({"action": "start", "job_id": job_id}).encode(),
        )

    def enqueue(self, job_id, cand_ids):
        sqs = client("sqs")
        for i in range(0, len(cand_ids), 10):
            entries = [{"Id": str(n), "MessageBody": json.dumps({"job_id": job_id, "cand_id": cid})}
                       for n, cid in enumerate(cand_ids[i:i + 10])]
            res = sqs.send_message_batch(QueueUrl=settings.candidate_queue_url, Entries=entries)
            if res.get("Failed"):
                raise RuntimeError(f"Failed to enqueue {len(res['Failed'])} candidates")

    def github(self, job_id, cand_id):
        # On-demand re-analysis outlasts the API Lambda's 29 s limit, so it runs in the worker.
        client("lambda").invoke(
            FunctionName=settings.worker_function,
            InvocationType="Event",
            Payload=json.dumps({"action": "github", "job_id": job_id, "cand_id": cand_id}).encode(),
        )


@lru_cache(maxsize=1)
def dispatcher():
    use_aws = settings.dispatch == "aws" or (
        settings.dispatch == "auto" and settings.storage == "aws" and bool(settings.candidate_queue_url)
    )
    return AwsDispatcher() if use_aws else LocalDispatcher()


# ------------------------------------------------------------------ interviewer briefing
def _briefing_key(job_id: str, cand_id: str) -> str:
    return f"briefings/{job_id}/{cand_id}.json"


def _briefing_inputs(job_id: str, cand_id: str) -> tuple[JobProfile, CandidateReport, InterviewBriefing]:
    """Stored screening analysis + the Nova-written questions (generated once per candidate, then stored,
    so repeated downloads, views and prints show the same questions)."""
    job = get_job(job_id)
    cand = _candidate(job_id, cand_id)
    if cand.status != "done" or not cand.resume or not cand.match or not cand.narrative or not job.job_profile:
        raise ServiceError(409, "This candidate hasn't finished screening yet")
    content: InterviewBriefing | None = None
    try:
        content = InterviewBriefing.model_validate_json(blobs().get(_briefing_key(job_id, cand_id)))
    except Exception:  # noqa: BLE001 - not generated yet (or unreadable): generate again
        content = None
    if content is None:
        with policy.override(job.policy):
            content = run_briefing_agent(job.job_profile, cand.resume, cand.match)
        try:
            blobs().put(_briefing_key(job_id, cand_id), content.model_dump_json().encode(), "application/json")
        except Exception:  # noqa: BLE001
            log.exception("Storing interview briefing failed for %s/%s", job_id, cand_id)
    return job.job_profile, cand, content


def briefing_pdf(job_id: str, cand_id: str) -> tuple[bytes, str]:
    """(PDF bytes, filename) of the Interviewer Briefing Report."""
    from . import briefing  # local import keeps reportlab out of the worker import path

    profile, cand, content = _briefing_inputs(job_id, cand_id)
    return briefing.to_pdf(profile, cand, content), briefing.filename(cand.resume.candidate_name or cand.filename)


def briefing_html(job_id: str, cand_id: str) -> str:
    """The Interviewer Report as a self-contained HTML page (print or save as PDF from the browser)."""
    from . import briefing_html as html_report

    return html_report.to_html(*_briefing_inputs(job_id, cand_id))
