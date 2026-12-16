import logging
import mimetypes
import re
import time
import uuid
from pathlib import Path
from urllib.parse import quote
from typing import Literal, Optional

from fastapi import Depends, FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse, RedirectResponse, Response
from fastapi.staticfiles import StaticFiles

from . import auth, observability, policy, reports, services
from .config import settings
from .schemas import (
    ChatReply, ChatRequest, GithubView, JobRole, JobState, LibraryCandidate, PolicyView, RoleIn, RuleSet, RuleSetIn,
    ScreenRequest, ScreeningPolicy, UploadRequest, UploadTicket,
)
from .services import ServiceError
from .storage import LocalBlobs

observability.setup_logging(settings.log_level)
log = logging.getLogger("api")

app = FastAPI(title="TalentMatch AI", dependencies=[Depends(auth.require_user)])


_REQUEST_ID = re.compile(r"^[A-Za-z0-9._-]{8,64}$")


@app.middleware("http")
async def observe(request: Request, call_next):
    """Correlation id + access log + latency/status metrics for every request."""
    incoming = request.headers.get("x-request-id", "")
    rid = incoming if _REQUEST_ID.match(incoming) else uuid.uuid4().hex
    token = observability.bind(request_id=rid)
    started = time.perf_counter()
    status = 500
    try:
        response = await call_next(request)
        status = response.status_code
    except Exception:  # noqa: BLE001
        log.exception("Unhandled error")
        response = JSONResponse(status_code=500, content={"detail": "Something went wrong on our side.", "request_id": rid})
    finally:
        ms = round((time.perf_counter() - started) * 1000)
        route = request.scope.get("route")
        path = getattr(route, "path", None) or ("/spa" if not request.url.path.startswith("/api/") else "/api/unmatched")
        public = request.url.path in ("/api/health", "/api/config") or not request.url.path.startswith("/api/")
        if not public:
            observability.emit_metric("ApiLatencyMs", ms, "Milliseconds")
            observability.emit_metric("ApiRequests", 1, StatusClass=f"{status // 100}xx")
        observability.event(
            log, "request", level=logging.DEBUG if public else logging.INFO,
            method=request.method, path=path, status=status, duration_ms=ms,
            user=getattr(request.state, "user", None),
        )
        observability.unbind(token)
    response.headers["X-Request-Id"] = rid
    return response


app.add_middleware(
    CORSMiddleware,
    allow_origins=[o.strip() for o in settings.cors_origins.split(",") if o.strip()],
    allow_methods=["*"],
    allow_headers=["*"],
    expose_headers=["X-Request-Id", "Content-Disposition"],
)


@app.exception_handler(ServiceError)
def _service_error(_: Request, e: ServiceError):
    return JSONResponse(status_code=e.status, content={"detail": e.message})


@app.get("/api/config")
def public_config():
    """Public: tells the SPA whether to show the login page and which Cognito app client to use."""
    return auth.public_config()


@app.get("/api/health")
def health():
    return {"ok": True, "storage": settings.storage, "fast_model": settings.nova_fast_model,
            "smart_model": settings.nova_smart_model, "max_resumes": settings.max_resumes,
            "max_file_mb": settings.max_file_mb}


# ---------------------------------------------------------------- job roles

@app.get("/api/roles", response_model=list[JobRole])
def list_roles():
    return services.list_roles()


@app.post("/api/roles", response_model=JobRole, status_code=201)
def create_role(inp: RoleIn):
    return services.create_role(inp)


@app.get("/api/roles/{role_id}", response_model=JobRole)
def get_role(role_id: str):
    return services.get_role(role_id)


@app.put("/api/roles/{role_id}", response_model=JobRole)
def update_role(role_id: str, inp: RoleIn):
    return services.update_role(role_id, inp)


@app.delete("/api/roles/{role_id}", status_code=204)
def delete_role(role_id: str):
    services.delete_role(role_id)
    return Response(status_code=204)


# ---------------------------------------------------------------- uploads

@app.post("/api/uploads", response_model=list[UploadTicket])
def create_uploads(req: UploadRequest):
    """Returns one short-lived upload URL per file. Browsers PUT files directly to storage (S3)."""
    return services.issue_uploads(req)


@app.put("/api/local-upload/{key:path}", include_in_schema=False)
async def local_upload(key: str, token: str, request: Request):
    store = services.blobs()
    if not isinstance(store, LocalBlobs):
        raise HTTPException(404, "Not found")
    limit = settings.max_file_mb * 1024 * 1024
    data = bytearray()
    async for chunk in request.stream():
        data += chunk
        if len(data) > limit:
            raise HTTPException(413, f"File is larger than {settings.max_file_mb} MB")
    try:
        store.accept_upload(key, token, bytes(data))
    except PermissionError as e:
        raise HTTPException(403, str(e)) from e
    except ValueError as e:
        raise HTTPException(400, str(e)) from e
    return Response(status_code=200)


# ---------------------------------------------------------------- screenings

@app.post("/api/screen", response_model=JobState, status_code=201)
def screen(req: ScreenRequest):
    return services.start_screening(req)


@app.get("/api/jobs/{job_id}", response_model=JobState)
def get_job(job_id: str):
    return services.get_job(job_id)


@app.get("/api/jobs/{job_id}/report")
def get_report(job_id: str, format: Literal["pdf", "json", "txt"] = "pdf", candidate: Optional[str] = None):
    job = services.get_job(job_id)
    if not reports.ranked(job, candidate):
        raise HTTPException(404, "No completed candidates to report on")
    suffix = f"-{candidate}" if candidate else ""
    fname = f"screening-report{suffix}.{format}"
    if format == "pdf":
        body, mime = reports.to_pdf(job, candidate), "application/pdf"
    elif format == "json":
        body, mime = reports.to_json(job, candidate).encode(), "application/json"
    else:
        body, mime = reports.to_text(job, candidate).encode(), "text/plain; charset=utf-8"

    # In AWS, write the report to S3 and redirect to a short-lived download link
    # (keeps large PDFs out of Lambda/API Gateway response limits).
    store = services.blobs()
    key = f"reports/{job_id}/{fname}"
    if not isinstance(store, LocalBlobs):
        store.put(key, body, mime)
        return RedirectResponse(store.download_url(key, fname), status_code=302)
    return Response(body, media_type=mime, headers={"Content-Disposition": f'attachment; filename="{fname}"'})


# ---------------------------------------------------------------- candidate library
@app.get("/api/candidates", response_model=list[LibraryCandidate])
def list_candidates(q: str = "", role: str = "", recommendation: str = ""):
    return services.list_candidates(q, role, recommendation)
@app.delete("/api/candidates/{job_id}/{cand_id}", status_code=204)
def delete_candidate(job_id: str, cand_id: str):
    services.delete_candidate(job_id, cand_id)
    return Response(status_code=204)
@app.get("/api/candidates/{job_id}/{cand_id}/resume")
def download_resume(job_id: str, cand_id: str):
    cand, key = services.resume_file(job_id, cand_id)
    store = services.blobs()
    if isinstance(store, LocalBlobs):
        mime = mimetypes.guess_type(cand.filename)[0] or "application/octet-stream"
        try:
            body = store.get(key)
        except FileNotFoundError:
            raise HTTPException(404, "The resume file is no longer available") from None
        return Response(body, media_type=mime,
                        headers={"Content-Disposition": f'attachment; filename="{quote(cand.filename)}"'})
    return RedirectResponse(store.download_url(key, quote(cand.filename)), status_code=302)


# ---------------------------------------------------------------- HR screening policy (settings, not prompts)
def _policy_view(p: ScreeningPolicy) -> PolicyView:
    return PolicyView(policy=p, summary=policy.describe(p))


@app.get("/api/policy", response_model=PolicyView)
def get_policy():
    return _policy_view(policy.current())


@app.put("/api/policy", response_model=PolicyView)
def put_policy(p: ScreeningPolicy):
    try:
        return _policy_view(policy.save(p))
    except policy.PolicyError as e:
        raise HTTPException(422, str(e)) from e


# ---------------------------------------------------------------- saved rule sets (pick one per screening)
@app.get("/api/rule-sets", response_model=list[RuleSet])
def list_rule_sets():
    return services.list_rule_sets()


@app.post("/api/rule-sets", response_model=RuleSet, status_code=201)
def create_rule_set(inp: RuleSetIn):
    return services.create_rule_set(inp)


@app.put("/api/rule-sets/{rs_id}", response_model=RuleSet)
def update_rule_set(rs_id: str, inp: RuleSetIn):
    return services.update_rule_set(rs_id, inp)


@app.delete("/api/rule-sets/{rs_id}", status_code=204)
def delete_rule_set(rs_id: str):
    services.delete_rule_set(rs_id)
    return Response(status_code=204)


@app.post("/api/policy/preview", response_model=PolicyView)
def preview_policy(p: ScreeningPolicy):
    """Plain-English summary of unsaved settings (lets the UI show the effect live). Saves nothing."""
    try:
        return _policy_view(policy.validate(p))
    except policy.PolicyError as e:
        raise HTTPException(422, str(e)) from e


# ---------------------------------------------------------------- recruiter chat assistant
@app.post("/api/chat", response_model=ChatReply)
def chat(req: ChatRequest):
    """Ask questions about everything stored from past screenings (read-only)."""
    from . import chat as chat_agent
    try:
        return ChatReply(reply=chat_agent.answer([m.model_dump() for m in req.messages]))
    except ValueError as e:
        raise HTTPException(400, str(e)) from e


# ---------------------------------------------------------------- GitHub analysis (optional, separate from scoring)
@app.get("/api/candidates/{job_id}/{cand_id}/github", response_model=GithubView)
def get_github(job_id: str, cand_id: str):
    return services.get_github(job_id, cand_id)


@app.post("/api/candidates/{job_id}/{cand_id}/github/analyze", response_model=GithubView, status_code=202)
def analyze_github(job_id: str, cand_id: str):
    return services.start_github_analysis(job_id, cand_id)


@app.get("/api/candidates/{job_id}/{cand_id}/github/report")
def github_report(job_id: str, cand_id: str, format: Literal["pdf", "json"] = "pdf"):
    key, body, fname = services.github_report_file(job_id, cand_id, format)
    mime = "application/pdf" if format == "pdf" else "application/json"
    store = services.blobs()
    if isinstance(store, LocalBlobs):
        try:
            body = body if body is not None else store.get(key)
        except FileNotFoundError:
            raise HTTPException(404, "GitHub report file is missing") from None
        return Response(body, media_type=mime, headers={"Content-Disposition": f'attachment; filename="{quote(fname)}"'})
    if body is not None:  # report files weren't stored at analysis time: store them now
        store.put(key, body, mime)
    return RedirectResponse(store.download_url(key, quote(fname)), status_code=302)


# ---------------------------------------------------------------- interviewer briefing report
@app.get("/api/candidates/{job_id}/{cand_id}/briefing")
def interviewer_briefing(job_id: str, cand_id: str, format: Literal["pdf", "html"] = "pdf"):
    if format == "html":  # small: always returned directly. The page's own CSP is repeated as a header.
        from .briefing_html import CSP
        return Response(services.briefing_html(job_id, cand_id), media_type="text/html; charset=utf-8",
                        headers={"Content-Security-Policy": CSP, "Cache-Control": "no-store"})
    body, fname = services.briefing_pdf(job_id, cand_id)
    store = services.blobs()
    if isinstance(store, LocalBlobs):
        return Response(body, media_type="application/pdf",
                        headers={"Content-Disposition": f'attachment; filename="{quote(fname)}"'})
    key = f"reports/{job_id}/briefing-{cand_id}.pdf"
    store.put(key, body, "application/pdf")
    return RedirectResponse(store.download_url(key, quote(fname)), status_code=302)


# ---------------------------------------------------------------- single-server production: serve the built UI

_DIST = Path(__file__).resolve().parents[2] / "frontend" / "dist"
if _DIST.is_dir():
    app.mount("/assets", StaticFiles(directory=_DIST / "assets"), name="assets")

    @app.get("/{path:path}", include_in_schema=False)
    def spa(path: str):
        if path.startswith("api/"):
            raise HTTPException(404, "Not found")
        file = (_DIST / path).resolve()
        if path and file.is_file() and file.is_relative_to(_DIST):
            return FileResponse(file)
        return FileResponse(_DIST / "index.html")
