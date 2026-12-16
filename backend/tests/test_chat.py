import time

import pytest

from app import chat
from app.schemas import (
    CandidateReport, EducationItem, LibraryCandidate, MatchResult, ReportNarrative, RequirementAssessment,
    ResumeProfile, WorkItem,
)

NOW = time.time()


def _row(cid, name, skills, years, score, rec, degree="B.Tech", college="IIT Bombay", age_days=0,
         certs=None, company="Acme", role="Backend Engineer", status="done"):
    cand = CandidateReport(
        id=cid, filename=f"{cid}.pdf", status=status,
        resume=ResumeProfile(
            candidate_name=name, email="x@y.io", phone="1", summary="s", total_years_experience=years, skills=skills,
            work_experience=[WorkItem(title="Dev", company=company, duration="2020-2024", highlights=[])],
            education=[EducationItem(degree=degree, institution=college, year="2019")], projects=[],
            certifications=certs or []),
        match=MatchResult(
            match_score=score, match_level="Good", skills_match_pct=50, experience_match_pct=50,
            matched_skills=skills[:1], missing_skills=["Kubernetes"], experience_assessment="ok", strengths=[],
            gaps=["No Kubernetes"],
            requirements=[RequirementAssessment(requirement="Kubernetes", kind="must_have", status="not_met")]),
        narrative=ReportNarrative(candidate_summary="sum", recommendation=rec, recommendation_rationale="Because."),
    )
    return LibraryCandidate(job_id="j1", job_status="done", role_title=role, created_at=NOW - age_days * 86400,
                            candidate=cand)


ROWS = [
    _row("a", "Asha", ["Python", "AWS"], 5, 82, "Strong Shortlist", certs=["AWS Certified Developer"]),
    _row("b", "Ben", ["Java"], 2, 40, "Reject", degree="MBA", college="Pune University", age_days=70),
    _row("c", "Cara", ["python", "Django"], 1, 55, "Maybe", company="Infosys", age_days=70),
    _row("d", "Dev", ["Python"], 9, 70, "Shortlist", status="error"),
]


def names(rows):
    return [r.candidate.resume.candidate_name for r in rows]


def test_skills_and_years_filters():
    assert names(chat.filter_rows(ROWS, skills=["Python"])) == ["Asha", "Cara"]  # best score first, errors excluded
    assert names(chat.filter_rows(ROWS, skills=["Python"], min_years=3)) == ["Asha"]
    assert names(chat.filter_rows(ROWS, skills=["Python", "Django"])) == ["Cara"]


def test_education_company_certification_and_recommendation():
    assert names(chat.filter_rows(ROWS, education="pune")) == ["Ben"]
    assert names(chat.filter_rows(ROWS, company="infosys")) == ["Cara"]
    assert names(chat.filter_rows(ROWS, certification="AWS Certified")) == ["Asha"]
    assert names(chat.filter_rows(ROWS, recommendation="reject")) == ["Ben"]
    assert names(chat.filter_rows(ROWS, min_score=60)) == ["Asha"]


def test_date_filters_find_candidates_screened_months_ago():
    old = (time.strftime("%Y-%m-%d", time.gmtime(NOW - 30 * 86400)))
    assert names(chat.filter_rows(ROWS, screened_before=old)) == ["Cara", "Ben"] or \
        sorted(names(chat.filter_rows(ROWS, screened_before=old))) == ["Ben", "Cara"]
    assert names(chat.filter_rows(ROWS, screened_after=old)) == ["Asha"]
    assert chat.filter_rows(ROWS, screened_after="not-a-date") != []  # bad dates are ignored, not crashes


def test_overview_and_detail_explain_rejection():
    o = chat.overview(ROWS)
    assert o["candidates_screened"] == 3 and o["failed_or_unreadable"] == 1
    assert o["recommendations"]["Reject"] == 1 and "python" in o["top_skills"]
    d = chat.candidate_detail(ROWS[1])
    assert d["recommendation"] == "Reject" and d["recommendation_rationale"] == "Because."
    assert d["requirements"][0]["status"] == "not_met" and d["gaps"] == ["No Kubernetes"]
    assert d["education"][0]["institution"] == "Pune University"


def test_tools_return_ids_and_cap_results():
    tools = {t.tool_name: t for t in chat.make_tools(lambda: ROWS, lambda r: "RESUME TEXT")}
    res = tools["search_candidates"](skills=["python"], limit=1)
    assert res["total_matches"] == 2 and res["shown"] == 1 and res["candidates"][0]["candidate_id"] == "a"
    assert tools["get_candidate"](job_id="j1", candidate_id="b")["name"] == "Ben"
    assert "error" in tools["get_candidate"](job_id="j1", candidate_id="zzz")
    assert tools["get_resume_text"](job_id="j1", candidate_id="a")["resume_text"] == "RESUME TEXT"


def test_history_trimming_and_validation():
    prior, q = chat._history([{"role": "assistant", "content": "hi"}, {"role": "user", "content": "one"},
                              {"role": "assistant", "content": "two"}, {"role": "user", "content": "three"}])
    assert q == "three" and [m["role"] for m in prior] == ["user", "assistant"]
    with pytest.raises(ValueError):
        chat._history([{"role": "user", "content": "q"}, {"role": "assistant", "content": "a"}])
