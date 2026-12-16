import io

from pypdf import PdfReader

from app import briefing, services
from app.schemas import (
    CandidateReport, EducationItem, InterviewBriefing, InterviewQuestion, MatchResult, ReportNarrative,
    ResumeProfile, WorkItem,
)
from tests.conftest import PROFILE


def _cand(long: bool = False) -> CandidateReport:
    n = 40 if long else 2
    return CandidateReport(
        id="c1", filename="jane.pdf", status="done",
        resume=ResumeProfile(candidate_name="Jane Roe", email="j@x.io", phone="123", summary="s",
                             total_years_experience=6, skills=["Python", "Go"] + [f"Tool{i}" for i in range(n)],
                             work_experience=[WorkItem(title="Dev", company="Acme", duration="2020-2024", highlights=[])],
                             education=[EducationItem(degree="BSc", institution="MIT", year="")],
                             projects=[], certifications=[]),
        match=MatchResult(match_score=72, match_level="Good", skills_match_pct=70, experience_match_pct=80,
                          matched_skills=["Python"], missing_skills=["AWS"], experience_assessment="ok",
                          strengths=["Strong Python & APIs <b>"] * (n // 4 + 1), gaps=["No AWS"]),
        narrative=ReportNarrative(candidate_summary="Solid backend dev.", recommendation="Shortlist",
                                  recommendation_rationale="Fits."),
    )


def _content(words: int = 5) -> InterviewBriefing:
    q = InterviewQuestion(question="Describe an API you built. " + "word " * words, focus="APIs",
                          expected_points=["Design choices", "Scaling"], evaluation_criteria=["Depth", "Clarity"],
                          follow_ups=["How did you test it?"])
    return InterviewBriefing(questions=[q] * 5)


def _text(pdf: bytes) -> tuple[int, str]:
    r = PdfReader(io.BytesIO(pdf))
    return len(r.pages), "\n".join(p.extract_text() for p in r.pages)


def test_pdf_has_all_sections_and_page_numbers():
    pages, text = _text(briefing.to_pdf(PROFILE, _cand(), _content()))
    assert 1 <= pages <= 3
    for s in ("Interviewer Briefing Report", "Jane Roe", "72", "Solid backend dev.", "EXPECTED ANSWER POINTS",
              "EVALUATION CRITERIA", "SUGGESTED FOLLOW-UPS", "Final recommendation", "CONFIDENTIAL",
              f"Page 1 of {pages}"):
        assert s in text


def test_long_content_never_exceeds_three_pages():
    pages, text = _text(briefing.to_pdf(PROFILE, _cand(long=True), _content(words=120)))
    assert pages <= 3
    assert "Final recommendation" in text


def test_briefing_endpoint_generates_once(local_mode, monkeypatch):
    calls = []
    monkeypatch.setattr(services, "run_briefing_agent", lambda *a: calls.append(1) or _content())
    cand = _cand()
    job = services.get_job.__globals__["JobState"](id="j1", status="done", job_profile=PROFILE, candidates=[cand])
    services.repo().create_job(job, {})
    body, name = services.briefing_pdf("j1", "c1")
    services.briefing_pdf("j1", "c1")
    assert body.startswith(b"%PDF") and name == "interviewer-briefing-jane-roe.pdf"
    assert len(calls) == 1


def test_html_report_is_complete_and_escaped():
    from app import briefing_html

    c = _cand()
    c.resume.candidate_name = "Jane <script>alert(1)</script>"
    html = briefing_html.to_html(PROFILE, c, _content())
    assert "<script>alert(1)" not in html and "&lt;script&gt;alert(1)" in html
    assert html.count("<script>") == 1  # only the hashed Print button script
    for s in ("Who is the candidate", "Career timeline", "Dev · Acme", "BSc", "Skills",
              "Strengths and areas to probe", "Expected answer points", "Suggested follow-ups",
              "Interviewer feedback", "Final recommendation", "CONFIDENTIAL", "counter(pages)"):
        assert s in html, s
    assert "Strong Python &amp; APIs &lt;b&gt;" in html


def test_single_candidate_screening_pdf_has_no_ranking_table(local_mode):
    from app import reports
    from app.schemas import JobState

    job = JobState(id="j", status="done", job_profile=PROFILE, candidates=[_cand()])
    _, single = _text(reports.to_pdf(job, "c1"))
    _, full = _text(reports.to_pdf(job))
    assert "Recommendation" in full.split("Jane Roe")[0]  # ranking header before the first candidate
    assert "Level" not in single.split("Jane Roe")[0]


def test_html_endpoint(local_mode, monkeypatch):
    from fastapi.testclient import TestClient
    from app.main import app
    from app.schemas import JobState

    monkeypatch.setattr(services, "run_briefing_agent", lambda *a: _content())
    services.repo().create_job(JobState(id="j2", status="done", job_profile=PROFILE, candidates=[_cand()]), {})
    res = TestClient(app).get("/api/candidates/j2/c1/briefing?format=html")
    assert res.status_code == 200 and res.headers["content-type"].startswith("text/html")
    assert "script-src 'sha256-" in res.headers["content-security-policy"]
    assert "Jane Roe" in res.text
