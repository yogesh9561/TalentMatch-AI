"""GitHub Profile Analyzer: public GitHub API client + the `github_profile_analyzer` Strands tool.

Metrics are computed in code from API responses; the model only interprets them. Uses stdlib
urllib so the Lambda bundle gains no dependencies.
"""
from __future__ import annotations

import json
import logging
import time
import urllib.error
import urllib.parse
import urllib.request
from collections import Counter
from datetime import datetime, timezone
from functools import lru_cache
from typing import Any, Callable, Optional

from strands import tool

from .config import settings
from .parsing import github_profile_url, is_valid_github_username
from .schemas import GithubLanguage, GithubMetrics, GithubRepo

log = logging.getLogger("github")

TOOL_NAME = "github_profile_analyzer"
_MAX_TEXT = 200  # profile/repo free text is untrusted and goes to the model: keep it short


class GithubError(Exception):
    """Base class. `status` maps onto GithubRecord.status."""

    status = "error"


class GithubRateLimited(GithubError):
    status = "rate_limited"


class GithubNotFound(GithubError):
    status = "not_found"


# ------------------------------------------------------------------ HTTP

def _http_get(url: str, headers: dict[str, str], timeout: float) -> tuple[int, dict[str, str], bytes]:
    """Single GET. Patched in tests."""
    req = urllib.request.Request(url, headers=headers, method="GET")
    try:
        with urllib.request.urlopen(req, timeout=timeout) as res:  # noqa: S310 - fixed https base URL
            return res.status, {k.lower(): v for k, v in res.headers.items()}, res.read()
    except urllib.error.HTTPError as e:
        return e.code, {k.lower(): v for k, v in (e.headers or {}).items()}, e.read() or b""


@lru_cache(maxsize=1)
def _token() -> str:
    if settings.github_token:
        return settings.github_token
    if settings.github_token_secret_arn:
        try:
            from .aws import client
            value = client("secretsmanager").get_secret_value(SecretId=settings.github_token_secret_arn)
            return (value.get("SecretString") or "").strip()
        except Exception:  # noqa: BLE001 - fall back to unauthenticated access
            log.warning("Couldn't read the GitHub token secret; using unauthenticated access", exc_info=True)
    return ""


class GithubClient:
    def __init__(self, token: str = "", budget_s: Optional[float] = None,
                 http: Callable[[str, dict, float], tuple[int, dict, bytes]] | None = None):
        self.base = settings.github_api_url.rstrip("/")
        self.deadline = time.monotonic() + (budget_s if budget_s is not None else settings.github_budget_s)
        self.http = http or _http_get
        self.headers = {
            "Accept": "application/vnd.github+json",
            "X-GitHub-Api-Version": "2022-11-28",
            "User-Agent": "TalentMatch-AI-GitHub-Analyzer",
        }
        if token:
            self.headers["Authorization"] = f"Bearer {token}"

    def get(self, path: str, params: Optional[dict] = None) -> Any:
        remaining = self.deadline - time.monotonic()
        if remaining <= 0:
            raise GithubError("GitHub data collection took too long")
        url = f"{self.base}{path}" + (f"?{urllib.parse.urlencode(params)}" if params else "")
        try:
            status, headers, body = self.http(url, self.headers, min(settings.github_timeout_s, remaining))
        except (urllib.error.URLError, TimeoutError, OSError) as e:
            raise GithubError(f"GitHub is unreachable ({type(e).__name__})") from e
        if status == 200:
            return json.loads(body or b"null")
        text = body.decode("utf-8", "ignore")[:300]
        if status == 429 or (status == 403 and (headers.get("x-ratelimit-remaining") == "0" or "rate limit" in text.lower())):
            reset = headers.get("x-ratelimit-reset")
            when = ""
            if reset and reset.isdigit():
                when = " (resets at " + datetime.fromtimestamp(int(reset), timezone.utc).strftime("%H:%M UTC") + ")"
            raise GithubRateLimited(f"GitHub API rate limit reached{when}")
        if status == 404:
            raise GithubNotFound("GitHub profile not found")
        raise GithubError(f"GitHub API returned HTTP {status}")


# ------------------------------------------------------------------ metrics

def _clip(text: Optional[str]) -> str:
    return " ".join((text or "").split())[:_MAX_TEXT]


def _search_count(gh: GithubClient, path: str, query: str, partial: list[str], label: str) -> Optional[int]:
    """Search API totals (separate, stricter rate limit). Failure only marks the metric unavailable."""
    try:
        return int(gh.get(path, {"q": query, "per_page": 1}).get("total_count", 0))
    except GithubError as e:
        partial.append(f"{label} unavailable: {e}")
        return None


def collect_metrics(username: str, client: Optional[GithubClient] = None) -> GithubMetrics:
    """All metrics for one public profile. Raises GithubNotFound/GithubRateLimited for the profile itself;
    secondary data that fails is recorded in `partial` instead."""
    if not is_valid_github_username(username):
        raise GithubNotFound("Not a valid GitHub username")
    gh = client or GithubClient(_token())
    partial: list[str] = []

    user = gh.get(f"/users/{username}")
    if (user or {}).get("type") == "Organization":
        raise GithubNotFound("The GitHub link points to an organization, not a personal profile")
    login = user.get("login") or username

    # Repositories owned by the user (first 100, most recently pushed).
    repos: list[dict] = []
    try:
        repos = gh.get(f"/users/{login}/repos", {"type": "owner", "sort": "pushed", "per_page": 100}) or []
    except GithubRateLimited:
        raise
    except GithubError as e:
        partial.append(f"Repositories unavailable: {e}")
    if int(user.get("public_repos") or 0) > len(repos) and repos:
        partial.append(f"Analyzed the {len(repos)} most recently updated of {user['public_repos']} repositories")
    originals = [r for r in repos if not r.get("fork")]
    forks = len(repos) - len(originals)

    # Language distribution: exact byte counts from the largest original repos.
    lang_bytes: Counter[str] = Counter()
    for r in sorted(originals, key=lambda r: r.get("size") or 0, reverse=True)[: settings.github_language_repos]:
        try:
            for lang, n in (gh.get(f"/repos/{login}/{r['name']}/languages") or {}).items():
                lang_bytes[lang] += int(n)
        except GithubError as e:
            partial.append(f"Language data incomplete: {e}")
            break
    if not lang_bytes and originals:
        # Fallback: each repo's primary language, weighted by repo count.
        lang_bytes = Counter(r["language"] for r in originals if r.get("language"))
        if lang_bytes:
            partial.append("Language share estimated from each repository's primary language")
    total_bytes = sum(lang_bytes.values()) or 1
    langs = [GithubLanguage(name=k, pct=round(v * 100 / total_bytes, 1)) for k, v in lang_bytes.most_common(8)]
    rest = round(100 - sum(l.pct for l in langs), 1)
    if len(lang_bytes) > 8 and rest > 0:
        langs.append(GithubLanguage(name="Other", pct=rest))

    top = sorted(originals, key=lambda r: (r.get("stargazers_count") or 0, r.get("pushed_at") or ""), reverse=True)[:6]
    top_repos = [
        GithubRepo(name=r["name"], description=_clip(r.get("description")), language=r.get("language") or "",
                   stars=r.get("stargazers_count") or 0, forks=r.get("forks_count") or 0,
                   pushed_at=(r.get("pushed_at") or "")[:10], url=r.get("html_url") or "")
        for r in top
    ]

    # Recent public activity (GitHub keeps ~90 days / 300 events).
    events: list[dict] = []
    try:
        for page in (1, 2, 3):
            batch = gh.get(f"/users/{login}/events/public", {"per_page": 100, "page": page}) or []
            events += batch
            if len(batch) < 100:
                break
    except GithubError as e:
        partial.append(f"Recent activity incomplete: {e}")
    kinds = Counter(e.get("type") for e in events)
    opened = lambda t: sum(1 for e in events if e.get("type") == t and (e.get("payload") or {}).get("action") == "opened")  # noqa: E731
    days = {(e.get("created_at") or "")[:10] for e in events if e.get("created_at")}

    q = f"author:{login}"
    return GithubMetrics(
        username=login,
        profile_url=user.get("html_url") or github_profile_url(login),
        name=_clip(user.get("name")),
        bio=_clip(user.get("bio")),
        account_created=(user.get("created_at") or "")[:10],
        public_repos=int(user.get("public_repos") or 0),
        original_repos=len(originals),
        forked_repos=forks,
        followers=int(user.get("followers") or 0),
        total_stars=sum(r.get("stargazers_count") or 0 for r in originals),
        languages=langs,
        top_repos=top_repos,
        commits_total=_search_count(gh, "/search/commits", q, partial, "Commit count"),
        prs_total=_search_count(gh, "/search/issues", f"{q} type:pr", partial, "Pull request count"),
        prs_merged=_search_count(gh, "/search/issues", f"{q} type:pr is:merged", partial, "Merged pull request count"),
        issues_total=_search_count(gh, "/search/issues", f"{q} type:issue", partial, "Issue count"),
        recent_events=len(events),
        recent_pushes=kinds.get("PushEvent", 0),
        recent_prs=opened("PullRequestEvent"),
        recent_issues=opened("IssuesEvent"),
        recent_active_days=len(days - {""}),
        last_active=max(days - {""}, default=""),
        partial=partial,
    )


# ------------------------------------------------------------------ Strands tool

def make_github_tool(allowed_username: str, sink: dict, collector: Callable[[str], GithubMetrics] | None = None):
    """A `github_profile_analyzer` tool bound to the username extracted from the resume.

    The tool refuses any other username, so content in a resume or GitHub bio can't redirect it.
    Collected metrics (or the error) are written to `sink` so the caller uses code-produced facts.
    """
    collect = collector or collect_metrics

    @tool(name=TOOL_NAME)
    def github_profile_analyzer(username: str) -> dict:
        """Analyze a candidate's public GitHub profile: repositories, programming language distribution,
        commits, pull requests, issues and recent contribution activity.

        Args:
            username: GitHub username of the candidate (as extracted from the resume).
        """
        if username.strip().lstrip("@").lower() != allowed_username.lower():
            return {"error": f"Only the candidate's own profile ({allowed_username}) may be analyzed."}
        if "metrics" in sink:  # idempotent: one collection per analysis
            return sink["metrics"].model_dump()
        try:
            metrics = collect(allowed_username)
        except GithubError as e:
            sink["error"] = e
            return {"error": str(e)}
        sink["metrics"] = metrics
        return metrics.model_dump()

    return github_profile_analyzer
