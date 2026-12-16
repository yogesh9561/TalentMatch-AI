"""The deterministic scoring engine: every branch of the formula, the caps and the band boundaries."""
import pytest

from app import scoring
from app.schemas import JobProfile, RequirementAssessment


def job(required=("Python", "AWS", "Docker", "SQL"), must=("5+ years backend",), nice=("Kubernetes",), min_years=5):
    return JobProfile(
        role_title="Backend Engineer", seniority="Senior", summary="s", required_skills=list(required),
        nice_to_have_skills=list(nice), min_years_experience=min_years, education_requirements=[],
        responsibilities=[], must_haves=list(must),
    )


def reqs(j: JobProfile, status="met", **override) -> list[RequirementAssessment]:
    """Every requirement of the job with one status; override={"Python": "not_met"} changes single ones."""
    items = (
        [("required_skill", s) for s in j.required_skills]
        + [("must_have", s) for s in j.must_haves]
        + [("nice_to_have", s) for s in j.nice_to_have_skills]
    )
    return [RequirementAssessment(requirement=t, kind=k, status=override.get(t, status), evidence="x") for k, t in items]


def score(j, assessed, years=8, relevance="strong", seniority="match", education="meets"):
    return scoring.compute(j, years, assessed, relevance, seniority, education)


# ---------------------------------------------------------------- the formula

def test_everything_met_scores_top_band():
    j = job()
    s, bd = score(j, reqs(j))
    assert s >= 95 and scoring.level_for(s) == "Excellent" and scoring.recommendation_for(s) == "Strong Shortlist"
    assert bd.caps_applied == [] and bd.skills_pct == 100 and bd.must_haves_pct == 100


def test_nothing_met_is_rejected():
    j = job()
    s, _ = score(j, reqs(j, "not_met"), years=0, relevance="weak", seniority="below", education="not_met")
    assert s < 25 and scoring.recommendation_for(s) == "Reject"


def test_partial_counts_half():
    j = job(required=("A", "B"), must=(), nice=())
    _, bd = score(j, reqs(j, "partial"))
    assert bd.skills_pct == 50


def test_score_is_deterministic():
    j = job()
    a = reqs(j, Python="partial", AWS="not_met")
    assert score(j, a) == score(j, list(a))


def test_weights_sum_to_one():
    assert sum(scoring.WEIGHTS.values()) == pytest.approx(1.0)


def test_years_below_minimum_lower_experience_component():
    j = job(min_years=10)
    _, full = score(j, reqs(j), years=10)
    _, half = score(j, reqs(j), years=5)
    _, none = score(j, reqs(j), years=0)
    assert full.experience_pct > half.experience_pct > none.experience_pct


def test_years_above_minimum_do_not_exceed_cap():
    j = job(min_years=5)
    _, a = score(j, reqs(j), years=5)
    _, b = score(j, reqs(j), years=30)
    assert a.experience_pct == b.experience_pct


def test_no_minimum_years_uses_relevance_only():
    j = job(min_years=None)
    _, bd = score(j, reqs(j), years=0, relevance="good")
    assert bd.experience_pct == 80


@pytest.mark.parametrize("relevance,expected", [("strong", 100), ("good", 80), ("partial", 55), ("weak", 25)])
def test_relevance_values(relevance, expected):
    j = job(min_years=None)
    assert score(j, reqs(j), relevance=relevance)[1].experience_pct == expected


def test_seniority_below_penalises_but_above_does_not():
    j = job(min_years=None)
    base = score(j, reqs(j), seniority="match")[1].experience_pct
    assert score(j, reqs(j), seniority="below")[1].experience_pct < base
    assert score(j, reqs(j), seniority="above")[1].experience_pct == base


@pytest.mark.parametrize("fit,expected", [("meets", 100), ("not_required", 100), ("partial", 60), ("not_met", 30)])
def test_education_values(fit, expected):
    j = job()
    assert score(j, reqs(j), education=fit)[1].education_pct == expected


def test_nice_to_have_adds_bonus_but_never_above_100():
    j = job(nice=("K8s", "Go"))
    with_nice = score(j, reqs(j))[0]
    without = score(j, reqs(j, **{"K8s": "not_met", "Go": "not_met"}))[0]
    assert with_nice >= without and with_nice <= 100
    assert score(j, reqs(j))[1].nice_to_have_bonus == scoring.NICE_BONUS_MAX


def test_job_without_skills_or_must_haves_still_scores_without_crashing():
    j = job(required=(), must=(), nice=())
    s, bd = score(j, [])
    assert 0 <= s <= 100 and bd.skills_pct is None and bd.must_haves_pct is None


def test_job_with_only_must_haves_reweights():
    j = job(required=(), must=("a", "b"), nice=())
    s, bd = score(j, reqs(j))
    assert bd.skills_pct is None and s >= 90


def test_result_always_within_bounds():
    j = job()
    for status in ("met", "partial", "not_met"):
        for years in (0, 3, 100):
            s, _ = score(j, reqs(j, status), years=years)
            assert 0 <= s <= 100


# ---------------------------------------------------------------- caps

def test_one_missing_must_have_caps_at_maybe():
    j = job()
    s, bd = score(j, reqs(j, **{"5+ years backend": "not_met"}))
    assert s == scoring.CAP_ONE_MUST_HAVE_MISSING and scoring.recommendation_for(s) == "Maybe"
    assert any("must-have" in c for c in bd.caps_applied)


def test_two_missing_must_haves_cap_at_reject():
    j = job(must=("a", "b"))
    s, bd = score(j, reqs(j, a="not_met", b="not_met"))
    assert s == scoring.CAP_MANY_MUST_HAVES_MISSING and scoring.recommendation_for(s) == "Reject"
    assert "2 must-have" in bd.caps_applied[0]


def test_partly_met_must_have_can_never_reach_shortlist():
    j = job()
    s, bd = score(j, reqs(j, **{"5+ years backend": "partial"}))
    assert s == scoring.CAP_PARTIAL_MUST_HAVE and scoring.recommendation_for(s) == "Maybe"
    assert bd.caps_applied == ["A must-have requirement is only partly met"]


def test_missing_must_have_wins_over_partial_one():
    j = job(must=("a", "b"))
    s, bd = score(j, reqs(j, a="not_met", b="partial"))
    assert s == scoring.CAP_ONE_MUST_HAVE_MISSING and len(bd.caps_applied) == 1


def test_meeting_every_requirement_without_the_nice_to_haves_stays_below_the_top():
    j = job()  # lists Kubernetes as nice to have
    basics = score(j, reqs(j, Kubernetes="not_met"))[0]
    everything = score(j, reqs(j))[0]
    assert basics == 95 and everything == 100 and basics < everything


def test_job_without_nice_to_haves_can_reach_100():
    j = job(nice=())
    assert score(j, reqs(j))[0] == 100


def test_years_in_an_unrelated_field_count_for_much_less():
    j = job(min_years=5)
    relevant = score(j, reqs(j), years=10, relevance="strong")[1].experience_pct
    unrelated = score(j, reqs(j), years=10, relevance="weak")[1].experience_pct
    assert relevant == 100 and unrelated == 38  # (25 relevance + 10 yrs * 0.25 / 5 = 50) / 2, rounded
    assert score(j, reqs(j), years=10, relevance="partial")[1].experience_pct == 78


def test_a_chef_with_ten_years_does_not_score_like_a_candidate():
    j = job()
    s, _ = score(j, reqs(j, "not_met"), years=10, relevance="weak", education="not_required")
    assert s < 30 and scoring.recommendation_for(s) == "Reject"


def test_core_skills_missing_caps_even_when_everything_else_is_perfect():
    j = job(must=())
    s, bd = score(j, reqs(j, "met", Python="not_met", AWS="not_met", Docker="not_met", SQL="not_met"))
    assert s <= scoring.CAP_CORE_SKILLS_MISSING and bd.caps_applied


def test_cap_does_not_raise_a_low_score():
    j = job(must=("a",))
    s, _ = score(j, reqs(j, "not_met"), years=0, relevance="weak")
    assert s < scoring.CAP_ONE_MUST_HAVE_MISSING


# ---------------------------------------------------------------- bands

@pytest.mark.parametrize("value,level,rec", [
    (100, "Excellent", "Strong Shortlist"), (80, "Excellent", "Strong Shortlist"),
    (79, "Good", "Shortlist"), (65, "Good", "Shortlist"),
    (64, "Fair", "Maybe"), (45, "Fair", "Maybe"),
    (44, "Poor", "Reject"), (0, "Poor", "Reject"),
])
def test_band_boundaries(value, level, rec):
    assert scoring.level_for(value) == level and scoring.recommendation_for(value) == rec


@pytest.mark.parametrize("value,edge", [(82, 80), (78, 80), (67, 65), (62, 65), (47, 45), (43, 45), (100, None), (55, None), (0, None)])
def test_nearest_boundary(value, edge):
    assert scoring.nearest_boundary(value) == edge


# ---------------------------------------------------------------- result object

def test_build_result_lists_partial_and_missing_skills():
    j = job(required=("Python", "AWS", "Go"), must=(), nice=())
    a = reqs(j, AWS="partial", Go="not_met")
    r = scoring.build_result(j, 8, a, "strong", "match", "meets", "ok", ["s"] * 9, ["g"] * 12)
    assert r.matched_skills == ["Python", "AWS (partial)"] and r.missing_skills == ["Go"]
    assert len(r.strengths) == 5 and len(r.gaps) == 8  # capped
    assert r.match_level == scoring.level_for(r.match_score) and r.breakdown is not None
    assert r.skills_match_pct == r.breakdown.skills_pct
