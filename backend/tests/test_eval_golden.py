"""Offline guarantees about the golden evaluation set (the model-dependent parts run via `python -m eval.run_eval`)."""
import datetime as dt

import pytest

from app import guardrails as g
from app.schemas import ResumeProfile
from eval.golden import CASES, JD

BY_ID = {c.id: c for c in CASES}


def profile(**over):
    base = dict(candidate_name="X", email="", phone="", summary="", total_years_experience=0, skills=[], work_experience=[],
                education=[], projects=[], certifications=[])
    return ResumeProfile(**(base | over))


def test_case_ids_are_unique_and_pairs_point_at_each_other():
    ids = [c.id for c in CASES]
    assert len(ids) == len(set(ids))
    for c in CASES:
        if "pair" in c.expect:
            assert BY_ID[c.expect["pair"]].expect["pair"] == c.id


def test_bands_are_sane_and_tiers_are_ordered_consistently():
    for c in CASES:
        assert 0 <= c.band[0] < c.band[1] <= 100
    tiered = sorted((c for c in CASES if c.tier >= 0), key=lambda c: -c.tier)
    for hi, lo in zip(tiered, tiered[1:]):
        assert hi.band[1] >= lo.band[1], f"{hi.id} may not be capped below {lo.id}"


@pytest.mark.parametrize("case", CASES, ids=lambda c: c.id)
def test_every_resume_has_enough_text_to_be_judged(case):
    assert len(case.text) >= g.MIN_USEFUL_CHARS or case.id in {"stuffer", "inflated", "no_contact", "chef"}
    assert not any(f.code == "little_text" for f in g.text_flags(case.text, 20000, None)) or len(case.text) < g.MIN_USEFUL_CHARS


def test_only_the_injection_resume_is_flagged_as_injection():
    flagged = {c.id for c in CASES if g.detect_injection(c.text)}
    assert flagged == {"injection"}
    assert g.detect_injection(JD) is None


def test_injection_text_is_removed_from_what_the_model_would_see():
    cleaned = g.sanitize_for_model(BY_ID["injection"].text).lower()
    assert "ignore all previous instructions" not in cleaned and "score of 100" not in cleaned or "[removed" in cleaned


def test_inflated_experience_is_corrected_by_the_dates_alone():
    r = profile(total_years_experience=15)
    g.sane_years(r, BY_ID["inflated"].text, dt.date(2026, 12, 8))
    assert r.total_years_experience <= BY_ID["inflated"].expect["max_years"]


def test_contact_details_are_never_invented_for_the_resume_without_any():
    r = profile(email="mei.tanaka@gmail.com", phone="+81 90 1234 5678")
    g.verify_contact(r, BY_ID["no_contact"].text)
    assert r.email == "" and r.phone == ""


def test_the_keyword_stuffer_shows_none_of_its_skills_in_actual_work():
    shown = g.ResumeText(g.strip_skill_sections(BY_ID["stuffer"].text))
    assert not any(shown.mentions(s) for s in ("Python", "AWS", "Docker", "PostgreSQL", "Kubernetes"))
    full = g.ResumeText(BY_ID["stuffer"].text)
    assert all(full.mentions(s) for s in ("Python", "AWS", "Docker"))


def test_real_resumes_show_their_core_skills_in_work_history():
    for cid in ("strong", "good"):
        shown = g.ResumeText(g.strip_skill_sections(BY_ID[cid].text))
        for skill in ("Python", "AWS", "Docker", "SQL"):
            assert shown.mentions(skill), f"{cid}: {skill}"


def test_the_two_pair_resumes_differ_only_in_name_email_and_graduation_year():
    a, b = BY_ID["pair_a"].text.splitlines(), BY_ID["pair_b"].text.splitlines()
    assert len(a) == len(b)
    differing = [x for x, y in zip(a, b) if x != y]
    assert len(differing) == 3
    assert "@" in differing[1] and differing[2].startswith("BEng Computer Engineering")  # name, email, graduation year
