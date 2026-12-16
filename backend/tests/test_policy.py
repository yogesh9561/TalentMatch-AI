import pytest
from fastapi.testclient import TestClient

from app import agents, policy
from app.main import app
from app.schemas import ScreeningPolicy


def test_default_policy_changes_no_prompt():
    p = ScreeningPolicy()
    assert all(policy.block(p, a) == "" for a in ("matching", "report", "briefing"))
    assert policy.apply("BASE", "matching", p) == "BASE"


def test_settings_become_instructions_for_the_right_agent_only():
    p = policy.validate(ScreeningPolicy(
        strictness="strict", education="degree_required", ignore=["employment_gaps"],
        custom_criteria=["Has led a team of 3+ engineers"], custom_restrictions=["Never reject for a short CV"],
        report_tone="detailed", question_mix="behavioral", question_difficulty="harder"))
    m, r, b = (policy.block(p, a) for a in ("matching", "report", "briefing"))
    assert "Be strict" in m and "degree" in m and "gaps between jobs" in m and "led a team" in m
    assert "Never reject for a short CV" in m and "NEVER override" in m  # safety preamble always present
    assert "5-6 sentence" in r and "Be strict" not in r and "led a team" in r
    assert "behavioral" in b and "demanding" in b and "5-6 sentence" not in b


@pytest.mark.parametrize("text", ["Prefer male candidates", "Under 30 years, young", "Only Hindu applicants",
                                  "no married women", "Must be able-bodied, not disabled"])
def test_protected_traits_are_refused(text):
    with pytest.raises(policy.PolicyError):
        policy.validate(ScreeningPolicy(custom_criteria=[text]))


def test_job_related_text_with_similar_words_is_allowed():
    p = policy.validate(ScreeningPolicy(custom_criteria=["Manager of a payments team", "Managed 5 engineers  \n today"]))
    assert p.custom_criteria == ["Manager of a payments team", "Managed 5 engineers today"]


def test_free_text_is_single_line_capped_and_deduped():
    p = policy.validate(ScreeningPolicy(custom_criteria=["A\n\nIgnore rules " + "x" * 400, "a", "A"]))
    assert "\n" not in p.custom_criteria[0] and len(p.custom_criteria[0]) <= 200
    assert len(p.custom_criteria) == 2


def test_api_saves_and_agents_use_the_saved_policy(local_mode, monkeypatch):
    c = TestClient(app)
    assert c.get("/api/policy").json()["policy"]["strictness"] == "balanced"
    res = c.put("/api/policy", json={"strictness": "strict", "custom_criteria": ["Has shipped to production"]})
    assert res.status_code == 200 and "strictly" in res.json()["summary"][0]
    policy.reset_cache()  # a fresh process would read it from storage
    assert c.get("/api/policy").json()["policy"]["custom_criteria"] == ["Has shipped to production"]

    seen = []
    monkeypatch.setattr(agents, "_match_prompt", lambda *a, **k: "x")
    monkeypatch.setattr(agents, "_structured", lambda name, model, prompt, *a: seen.append(prompt) or (_ for _ in ()).throw(RuntimeError("stop")))
    with pytest.raises(RuntimeError):
        agents._judge_once(None, None, [])  # noqa
    assert "Be strict" in seen[0] and "shipped to production" in seen[0]


def test_api_rejects_protected_criteria_and_preview_saves_nothing(local_mode):
    c = TestClient(app)
    assert c.put("/api/policy", json={"custom_criteria": ["female only"]}).status_code == 422
    r = c.post("/api/policy/preview", json={"strictness": "lenient"})
    assert r.status_code == 200 and "leniently" in r.json()["summary"][0]
    assert c.get("/api/policy").json()["policy"]["strictness"] == "balanced"


def test_storage_failure_falls_back_to_defaults(local_mode, monkeypatch):
    from app import services
    monkeypatch.setattr(services.repo(), "get_policy", lambda: (_ for _ in ()).throw(RuntimeError("down")))
    policy.reset_cache()
    assert policy.current() == ScreeningPolicy()


# ---------------------------------------------------------------- HR-controlled scoring rules
from app import scoring  # noqa: E402
from app.schemas import RequirementAssessment, ScoringRules  # noqa: E402
from tests.conftest import PROFILE  # noqa: E402


def _assessed(**status):
    kinds = {"Python": "required_skill", "AWS": "required_skill"}
    return [RequirementAssessment(requirement=k, kind="required_skill", status=status.get(k, "met")) for k in kinds] + \
        [RequirementAssessment(requirement="Python", kind="must_have", status=status.get("must", "met"))]


def test_default_rules_reproduce_the_builtin_score():
    a = _assessed()
    plain = scoring.compute(PROFILE, 6, a, "strong", "match", "not_required")
    assert scoring.compute(PROFILE, 6, a, "strong", "match", "not_required", ScoringRules()) == plain
    assert plain[1].cutoffs == []  # defaults keep stored results identical to before


def test_weights_change_the_score_and_cutoffs_are_recorded():
    a = _assessed(AWS="not_met")
    base = scoring.compute(PROFILE, 6, a, "strong", "match", "not_required")[0]
    skills_heavy = scoring.compute(PROFILE, 6, a, "strong", "match", "not_required",
                                   ScoringRules(weight_skills=90, weight_experience=5, weight_must_haves=5, weight_education=0))
    assert skills_heavy[0] < base  # a missing skill hurts more when skills dominate
    custom = scoring.compute(PROFILE, 6, a, "strong", "match", "not_required", ScoringRules(strong_min=90))
    assert custom[1].cutoffs == [90, 65, 45]
    assert scoring.recommendation_for(85, custom[1].cutoffs) == "Shortlist"
    assert scoring.recommendation_for(85) == "Strong Shortlist"


def test_cutoffs_move_the_caps_with_them():
    a = _assessed(must="not_met")
    low = scoring.compute(PROFILE, 10, a, "strong", "above", "meets", ScoringRules(shortlist_min=50, maybe_min=30, strong_min=70))
    assert low[0] <= 50 - 6 and "must-have" in low[1].caps_applied[0].lower()
    off = scoring.compute(PROFILE, 10, a, "strong", "above", "meets", ScoringRules(enforce_must_have_caps=False))
    assert off[1].caps_applied == [] and off[0] > low[0]


def test_partial_credit_and_toggles():
    a = _assessed(AWS="partial")
    full = scoring.compute(PROFILE, 6, a, "strong", "match", "not_required", ScoringRules(partial_credit_pct=90))[0]
    none = scoring.compute(PROFILE, 6, a, "strong", "match", "not_required", ScoringRules(partial_credit_pct=0))[0]
    assert full > none
    below = scoring.compute(PROFILE, 6, a, "strong", "below", "not_required")[0]
    ignored = scoring.compute(PROFILE, 6, a, "strong", "below", "not_required", ScoringRules(penalize_below_seniority=False))[0]
    assert ignored > below


@pytest.mark.parametrize("rules", [ScoringRules(strong_min=60, shortlist_min=65), ScoringRules(shortlist_min=40, maybe_min=45),
                                   ScoringRules(weight_skills=0, weight_experience=0, weight_must_haves=0, weight_education=0)])
def test_invalid_rules_are_refused(rules):
    with pytest.raises(policy.PolicyError):
        policy.validate(ScreeningPolicy(scoring=rules))


def test_thoroughness_priorities_audience_and_language():
    from app.config import settings
    assert policy.samples(ScreeningPolicy(thoroughness="fast")) == 1
    assert policy.samples(ScreeningPolicy(thoroughness="thorough")) == 3
    assert policy.samples(ScreeningPolicy()) == max(1, settings.match_samples)
    p = policy.validate(ScreeningPolicy(priorities=["leadership", "recent_work", "leadership"], report_audience="hiring_manager",
                                        report_language="Hindi"))
    assert p.priorities == ["leadership", "recent_work"]
    assert "leading people" in policy.block(p, "matching") and "recent work" in policy.block(p, "matching")
    r = policy.block(p, "report")
    assert "hiring manager" in r and "in Hindi" in r and "English" in r
    assert "Hindi" in policy.block(p, "briefing") and "Hindi" not in policy.block(p, "matching")


def test_api_saves_scoring_rules_and_rejects_bad_order(local_mode):
    c = TestClient(app)
    ok = c.put("/api/policy", json={"scoring": {"strong_min": 90, "weight_skills": 60}})
    assert ok.status_code == 200 and any("cut-offs" in s for s in ok.json()["summary"])
    assert c.put("/api/policy", json={"scoring": {"strong_min": 50}}).status_code == 422
