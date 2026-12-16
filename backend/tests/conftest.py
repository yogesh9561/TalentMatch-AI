"""Shared fixtures. Agents are faked so tests never call Bedrock."""
import os
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
os.environ.setdefault("AWS_DEFAULT_REGION", "ap-south-1")
# Tests must not depend on a developer's backend/.env: real env vars win over the .env file.
for _name in ("COGNITO_USER_POOL_ID", "COGNITO_CLIENT_ID"):
    os.environ[_name] = ""
os.environ["MATCH_SAMPLES"] = "1"

from app import aws, github_tool, services  # noqa: E402
from app.config import settings  # noqa: E402
from app.schemas import (  # noqa: E402
    GithubAnalysisReport, GithubLanguage, GithubMetrics, GithubNarrative, GithubRepo, JobProfile, MatchResult,
    ReportNarrative, ResumeProfile,
)

PROFILE = JobProfile(
    role_title="Backend Engineer", seniority="Senior", summary="Build APIs.", required_skills=["Python", "AWS"],
    nice_to_have_skills=["Docker"], min_years_experience=5, education_requirements=[], responsibilities=["APIs"],
    must_haves=["Python"],
)


def fake_resume(text):
    return ResumeProfile(candidate_name=text.split(",")[0].strip(), email="", phone="", summary="s",
                         total_years_experience=5, skills=["Python"], work_experience=[], education=[],
                         projects=[], certifications=[])


def fake_match(_p, r, _text=""):
    score = 90 if "Senior" in r.candidate_name else 40
    return MatchResult(match_score=score, match_level="Excellent" if score > 80 else "Poor", skills_match_pct=score,
                       experience_match_pct=score, matched_skills=["Python"], missing_skills=[],
                       experience_assessment="ok", strengths=["x"], gaps=[])


def fake_report(_p, _r, m):
    return ReportNarrative(candidate_summary="sum", recommendation="Strong Shortlist" if m.match_score > 80 else "Reject",
                           recommendation_rationale="why")


def sample_metrics(username="janedoe", **over):
    data = dict(
        username=username, profile_url=f"https://github.com/{username}", name="Jane", public_repos=3,
        original_repos=2, forked_repos=1, followers=5, total_stars=12,
        languages=[GithubLanguage(name="Python", pct=75.0), GithubLanguage(name="Go", pct=25.0)],
        top_repos=[GithubRepo(name="api", description="REST API", language="Python", stars=10, forks=2,
                              pushed_at="2026-11-01", url=f"https://github.com/{username}/api")],
        commits_total=420, prs_total=30, prs_merged=25, issues_total=7, recent_events=40, recent_pushes=20,
        recent_prs=3, recent_issues=1, recent_active_days=15, last_active="2026-12-01",
    )
    return GithubMetrics(**(data | over))


def sample_narrative():
    return GithubNarrative(overall_summary="Active Python developer.", technical_strengths=["Python APIs"],
                           project_insights=["api: REST service with 10 stars"], contribution_summary="420 commits.",
                           areas_requiring_review=["Ask about testing practices"], data_limitations=[])


def fake_github(username):
    return GithubAnalysisReport(metrics=sample_metrics(username), narrative=sample_narrative())


@pytest.fixture(autouse=True)
def no_github_network(monkeypatch):
    """Tests must never reach api.github.com; GitHub tests inject their own fake HTTP."""
    def blocked(*_a, **_k):
        raise AssertionError("unexpected GitHub network call")

    monkeypatch.setattr(github_tool, "_http_get", blocked)
    github_tool._token.cache_clear()


@pytest.fixture
def jd_calls(monkeypatch):
    calls = []

    def fake_jd(text):
        calls.append(text)
        return PROFILE

    monkeypatch.setattr(services, "run_jd_agent", fake_jd)
    monkeypatch.setattr(services, "run_resume_agent", fake_resume)
    monkeypatch.setattr(services, "run_matching_agent", fake_match)
    monkeypatch.setattr(services, "run_report_agent", fake_report)
    monkeypatch.setattr(services, "run_github_agent", fake_github)
    return calls


def reset_caches():
    from app import policy
    policy.reset_cache()
    for f in (services.repo, services.blobs, services.dispatcher, aws.session, aws.client, aws.table, aws.dynamodb_resource):
        f.cache_clear()


@pytest.fixture
def local_mode(tmp_path, monkeypatch, jd_calls):
    monkeypatch.setattr(settings, "storage", "local")
    monkeypatch.setattr(settings, "data_dir", str(tmp_path))
    monkeypatch.setattr(settings, "aws_profile", "")
    monkeypatch.setattr(settings, "dispatch", "auto")
    reset_caches()
    yield jd_calls
    reset_caches()
