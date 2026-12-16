"""Deterministic scoring.

The Matching Agent only *judges* each requirement (met / partial / not met, with evidence). Everything numeric
happens here, so identical judgements always give the identical score, and every point is explainable.

    score = weighted average of
        required skills      45 %
        experience           30 %   (years vs. minimum, and relevance of past work)
        must-haves           15 %
        education            10 %
    (components that don't apply to a job are left out and the rest re-weighted)
    + up to 5 bonus points for nice-to-have skills (when the job lists any, the weighted part tops out at 95)
    then capped when must-haves or core skills are missing (or a must-have is only partly met).
    Years of experience are discounted by how relevant that work is to the role.
"""
from __future__ import annotations

from typing import Iterable, Optional

from .schemas import JobProfile, MatchResult, RequirementAssessment, ScoreBreakdown, ScoringRules

DEFAULT_RULES = ScoringRules()

STATUS_VALUE = {"met": 1.0, "partial": 0.5, "not_met": 0.0}
RELEVANCE_VALUE = {"strong": 100.0, "good": 80.0, "partial": 55.0, "weak": 25.0}
EDUCATION_VALUE = {"meets": 100.0, "not_required": 100.0, "partial": 60.0, "not_met": 30.0}
SENIORITY_FACTOR = {"below": 0.85, "match": 1.0, "above": 1.0}

WEIGHTS = {"skills": 0.45, "experience": 0.30, "must_haves": 0.15, "education": 0.10}
NICE_BONUS_MAX = 5.0
# When a job lists nice-to-haves, meeting every requirement is worth 95; the last 5 points have to be earned with
# them. Otherwise a candidate with only the basics and one with everything would both score 100.
HEADROOM_WITH_NICE_TO_HAVES = 95.0
# Years in an unrelated field count for less: ten years as a chef are not ten years of backend engineering.
YEARS_RELEVANCE = {"strong": 1.0, "good": 0.9, "partial": 0.6, "weak": 0.25}

# Score bands shared by the level, the recommendation and the UI. (lower bound, level, recommendation)
BANDS = [
    (80, "Excellent", "Strong Shortlist"),
    (65, "Good", "Shortlist"),
    (45, "Fair", "Maybe"),
    (0, "Poor", "Reject"),
]
CAP_PARTIAL_MUST_HAVE = 64          # a must-have that is only partly met can never reach Shortlist
CAP_ONE_MUST_HAVE_MISSING = 59
CAP_MANY_MUST_HAVES_MISSING = 44
CAP_CORE_SKILLS_MISSING = 44
CORE_SKILLS_MIN_PCT = 20


def bands_for(cutoffs: Optional[list[int]] = None) -> list[tuple[int, str, str]]:
    """The score bands for [strong, shortlist, maybe] cut-offs (None / empty = the built-in 80 / 65 / 45)."""
    if not cutoffs or len(cutoffs) != 3:
        return BANDS
    return [(cutoffs[0], BANDS[0][1], BANDS[0][2]), (cutoffs[1], BANDS[1][1], BANDS[1][2]),
            (cutoffs[2], BANDS[2][1], BANDS[2][2]), (0, BANDS[3][1], BANDS[3][2])]


def cutoffs_of(rules: ScoringRules) -> list[int]:
    return [rules.strong_min, rules.shortlist_min, rules.maybe_min]


def level_for(score: int, cutoffs: Optional[list[int]] = None) -> str:
    return next(level for low, level, _ in bands_for(cutoffs) if score >= low)


def recommendation_for(score: int, cutoffs: Optional[list[int]] = None) -> str:
    return next(rec for low, _, rec in bands_for(cutoffs) if score >= low)


def nearest_boundary(score: int, margin: int = 3, cutoffs: Optional[list[int]] = None) -> Optional[int]:
    """A band cut-off within `margin` points of the score (so the UI can say 'borderline'), else None."""
    for low, _, _ in bands_for(cutoffs):
        if low and abs(score - low) <= margin:
            return low
    return None


def _coverage(items: Iterable[RequirementAssessment], partial: float = 0.5) -> Optional[float]:
    items = list(items)
    if not items:
        return None
    value = {**STATUS_VALUE, "partial": partial}
    return 100.0 * sum(value[i.status] for i in items) / len(items)


def compute(
    job: JobProfile,
    candidate_years: float,
    assessed: list[RequirementAssessment],
    relevance: str,
    seniority_fit: str,
    education_fit: str,
    rules: Optional[ScoringRules] = None,
) -> tuple[int, ScoreBreakdown]:
    """Returns (score 0-100, breakdown). `rules` are HR's scoring settings (None = the built-in ones)."""
    r = rules or DEFAULT_RULES
    weights = {"skills": r.weight_skills, "experience": r.weight_experience,
               "must_haves": r.weight_must_haves, "education": r.weight_education}
    partial = r.partial_credit_pct / 100.0
    by_kind = lambda k: [a for a in assessed if a.kind == k]  # noqa: E731
    skills = _coverage(by_kind("required_skill"), partial)
    must = _coverage(by_kind("must_have"), partial)
    nice = _coverage(by_kind("nice_to_have"), partial)

    # Experience: years against the stated minimum (if any) and how relevant the past work is.
    parts = [RELEVANCE_VALUE[relevance]]
    if job.min_years_experience and job.min_years_experience > 0:
        relevant_years = max(candidate_years, 0) * (YEARS_RELEVANCE[relevance] if r.discount_unrelated_years else 1.0)
        parts.append(min(relevant_years / job.min_years_experience, 1.0) * 100.0)
    experience = (sum(parts) / len(parts)) * (SENIORITY_FACTOR[seniority_fit] if r.penalize_below_seniority else 1.0)
    education = EDUCATION_VALUE[education_fit]

    components = {"skills": skills, "experience": experience, "must_haves": must, "education": education}
    active = {k: v for k, v in components.items() if v is not None and weights[k] > 0}
    if not active:  # every weight HR zeroed belongs to a part this job doesn't use: fall back to the defaults
        active = {k: v for k, v in components.items() if v is not None}
        weights = dict(WEIGHTS)
    weight_sum = sum(weights[k] for k in active)
    base = sum(weights[k] * v for k, v in active.items()) / weight_sum
    if nice is not None:
        base *= (100.0 - r.nice_bonus_max) / 100.0
    bonus = r.nice_bonus_max * (nice / 100.0) if nice is not None else 0.0
    raw = min(base + bonus, 100.0)

    caps: list[str] = []
    score = raw
    missing_must = sum(1 for a in by_kind("must_have") if a.status == "not_met")
    partial_must = sum(1 for a in by_kind("must_have") if a.status == "partial")
    # The caps follow HR's cut-offs (defaults give the classic 64 / 59 / 44): a partly met must-have stays below
    # Shortlist, a missing one a little lower, and several missing ones below Maybe.
    cap_partial = r.shortlist_min - 1
    cap_one = max(r.shortlist_min - 6, r.maybe_min)
    cap_many = r.maybe_min - 1
    if not r.enforce_must_have_caps:
        pass
    elif missing_must >= 2 and score > cap_many:
        score = cap_many
        caps.append(f"{missing_must} must-have requirements are missing")
    elif missing_must == 1 and score > cap_one:
        score = cap_one
        caps.append("A must-have requirement is missing")
    elif partial_must and score > cap_partial:
        score = cap_partial
        caps.append("A must-have requirement is only partly met")
    if r.enforce_core_skills_cap and skills is not None and skills < CORE_SKILLS_MIN_PCT and score > cap_many:
        score = cap_many
        caps.append("Almost none of the required skills were found")

    final = int(round(max(0.0, min(score, 100.0)) + 1e-9))
    breakdown = ScoreBreakdown(
        skills_pct=None if skills is None else round(skills),
        must_haves_pct=None if must is None else round(must),
        experience_pct=round(experience),
        education_pct=round(education),
        nice_to_have_bonus=round(bonus, 1),
        raw_score=round(raw, 1),
        caps_applied=caps,
        cutoffs=cutoffs_of(r) if r != DEFAULT_RULES else [],
    )
    return final, breakdown


def build_result(
    job: JobProfile,
    candidate_years: float,
    assessed: list[RequirementAssessment],
    relevance: str,
    seniority_fit: str,
    education_fit: str,
    experience_assessment: str,
    strengths: list[str],
    gaps: list[str],
    rules: Optional[ScoringRules] = None,
) -> MatchResult:
    score, bd = compute(job, candidate_years, assessed, relevance, seniority_fit, education_fit, rules)
    skills = [a for a in assessed if a.kind == "required_skill"]
    matched = [a.requirement if a.status == "met" else f"{a.requirement} (partial)" for a in skills if a.status != "not_met"]
    missing = [a.requirement for a in skills if a.status == "not_met"]
    return MatchResult(
        match_score=score,
        match_level=level_for(score, bd.cutoffs),  # type: ignore[arg-type]
        skills_match_pct=bd.skills_pct if bd.skills_pct is not None else (bd.must_haves_pct or 0),
        experience_match_pct=bd.experience_pct or 0,
        matched_skills=matched,
        missing_skills=missing,
        experience_assessment=experience_assessment,
        strengths=strengths[:5],
        gaps=gaps[:8],
        requirements=assessed,
        breakdown=bd,
    )
