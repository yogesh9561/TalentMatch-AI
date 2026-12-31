import time
from typing import Literal, Optional

from pydantic import BaseModel, Field, field_validator


# ---------- Agent output schemas (used as Strands structured_output_model) ----------

class JobProfile(BaseModel):
    """Structured understanding of a job description."""

    role_title: str = Field(description="Job title")
    seniority: str = Field(description="Seniority level, e.g. Junior, Mid, Senior, Lead; 'Not specified' if unknown")
    summary: str = Field(description="Two sentence summary of the role")
    required_skills: list[str] = Field(description="Skills explicitly required")
    nice_to_have_skills: list[str] = Field(description="Skills that are preferred but optional")
    min_years_experience: Optional[float] = Field(default=None, description="Minimum years of experience required, null if unspecified")
    education_requirements: list[str] = Field(description="Education requirements, empty if none")
    responsibilities: list[str] = Field(description="Key responsibilities")
    must_haves: list[str] = Field(description="Non-negotiable requirements")


class WorkItem(BaseModel):
    title: str
    company: str
    duration: str = Field(description="Dates or duration as written, e.g. 'Jan 2020 - Mar 2023'")
    highlights: list[str] = Field(description="Up to 4 key achievements or responsibilities")


class EducationItem(BaseModel):
    degree: str
    institution: str
    year: str = Field(description="Graduation year or range, empty string if unknown")


class ResumeProfile(BaseModel):
    """Structured data extracted from a resume."""

    candidate_name: str = Field(description="Full name; 'Unknown' if not found")
    email: str = Field(description="Email, empty string if none")
    phone: str = Field(description="Phone, empty string if none")
    summary: str = Field(description="One or two sentence professional summary")
    total_years_experience: float = Field(description="Estimated total years of professional experience")
    skills: list[str] = Field(description="Technical and soft skills")
    work_experience: list[WorkItem]
    education: list[EducationItem]
    projects: list[str] = Field(description="Project names with a short description")
    certifications: list[str]


class RequirementJudgement(BaseModel):
    """The Matching Agent's verdict on ONE job requirement. The model judges; code computes the score."""

    id: int = Field(description="The requirement number from the list you were given (R1 -> 1)")
    status: Literal["met", "partial", "not_met"] = Field(
        description="met = clearly demonstrated in the resume; partial = related or weaker evidence; "
                    "not_met = no evidence in the resume"
    )
    evidence: str = Field(
        description="A short quote or fact copied from the resume that proves it (max 25 words). "
                    "Empty string when not_met."
    )


class MatchAssessment(BaseModel):
    """What the Matching Agent returns. It never returns a numeric score."""

    requirements: list[RequirementJudgement] = Field(description="One entry for EVERY requirement id given")
    experience_relevance: Literal["strong", "good", "partial", "weak"] = Field(
        description="How relevant the candidate's past work is to this role's domain and responsibilities"
    )
    seniority_fit: Literal["below", "match", "above"] = Field(
        description="Candidate seniority compared with the role's seniority"
    )
    education_fit: Literal["meets", "partial", "not_met", "not_required"] = Field(
        description="Education compared with the stated education requirements"
    )
    experience_assessment: str = Field(description="One or two sentences on experience fit")
    strengths: list[str] = Field(description="3-5 concrete strengths relative to the job, each backed by the resume")
    gaps: list[str] = Field(description="Concrete gaps relative to the job, empty if none")


class RequirementAssessment(BaseModel):
    """A judged requirement after code-side verification against the resume text."""

    requirement: str
    kind: Literal["required_skill", "must_have", "nice_to_have"]
    status: Literal["met", "partial", "not_met"]
    evidence: str = ""
    # False when the model claimed it but the claim could not be found in the resume (counted as not met)
    verified: bool = True
    # False when a skill only appears in a skills list and is not shown in the work history (partial credit only)
    demonstrated: bool = True


class ScoreBreakdown(BaseModel):
    """How match_score was computed (all by code, so the same inputs always give the same score)."""

    skills_pct: Optional[int] = None
    must_haves_pct: Optional[int] = None
    experience_pct: Optional[int] = None
    education_pct: Optional[int] = None
    nice_to_have_bonus: float = 0
    raw_score: float = 0
    caps_applied: list[str] = []
    # [strong shortlist, shortlist, maybe] cut-offs used for THIS score, so later steps (recommendation, review
    # flags) agree with it even if HR changes the rules in between. Empty = the built-in 80 / 65 / 45.
    cutoffs: list[int] = []


class QualityFlag(BaseModel):
    """A reason a human should double-check a result (level 'review') or a note about how it was produced."""

    code: str
    message: str
    level: Literal["info", "review"] = "info"


class MatchResult(BaseModel):
    """Comparison of one candidate against the job."""

    match_score: int = Field(ge=0, le=100, description="Overall fit from 0 (no fit) to 100 (perfect fit)")
    match_level: Literal["Excellent", "Good", "Fair", "Poor"] = Field(
        description="Excellent >= 80, Good 65-79, Fair 45-64, Poor < 45"
    )
    skills_match_pct: int = Field(ge=0, le=100, description="Percent of required skills the candidate demonstrates")
    experience_match_pct: int = Field(ge=0, le=100, description="How well experience level and domain fit the role")
    matched_skills: list[str]
    missing_skills: list[str]
    experience_assessment: str = Field(description="One or two sentences on experience fit")
    strengths: list[str] = Field(description="3-5 concrete strengths relative to the job")
    gaps: list[str] = Field(description="Concrete gaps relative to the job, empty if none")
    # Added for explainability. Defaults keep previously stored results readable.
    requirements: list[RequirementAssessment] = []
    breakdown: Optional[ScoreBreakdown] = None


class ReportNarrative(BaseModel):
    """HR-facing narrative for a candidate."""

    candidate_summary: str = Field(description="3-4 sentence summary of the candidate for HR")
    recommendation: Literal["Strong Shortlist", "Shortlist", "Maybe", "Reject"]
    recommendation_rationale: str = Field(description="2-3 sentences justifying the recommendation")


class InterviewQuestion(BaseModel):
    """One tailored interview question with what the interviewer needs to judge the answer."""

    question: str = Field(description="The question, specific to this candidate and role")
    focus: str = Field(description="Skill, gap or experience area it probes, 1-4 words")
    expected_points: list[str] = Field(description="2-4 points a strong answer should cover")
    evaluation_criteria: list[str] = Field(description="2-3 short criteria for rating the answer")
    follow_ups: list[str] = Field(description="1-2 follow-up questions")


class InterviewBriefing(BaseModel):
    """Nova-written interviewer briefing content (the rest of the report comes from stored analysis)."""

    questions: list[InterviewQuestion] = Field(description="Exactly 5 customized interview questions")


# ---------- GitHub analysis (optional, separate from JD matching) ----------

class GithubLanguage(BaseModel):
    name: str
    pct: float = Field(description="Share of analyzed source bytes, 0-100")


class GithubRepo(BaseModel):
    name: str
    description: str = ""
    language: str = ""
    stars: int = 0
    forks: int = 0
    pushed_at: str = ""
    url: str = ""


class GithubMetrics(BaseModel):
    """Facts collected from the public GitHub API. Produced by code, never by the model."""

    username: str
    profile_url: str
    name: str = ""
    bio: str = ""
    account_created: str = ""
    public_repos: int = 0
    original_repos: int = 0
    forked_repos: int = 0
    followers: int = 0
    total_stars: int = 0
    languages: list[GithubLanguage] = []
    top_repos: list[GithubRepo] = []
    commits_total: Optional[int] = Field(default=None, description="Public commits authored (search API); null if unavailable")
    prs_total: Optional[int] = None
    prs_merged: Optional[int] = None
    issues_total: Optional[int] = None
    recent_events: int = Field(default=0, description="Public events in the recent window (max ~90 days / 300 events)")
    recent_pushes: int = 0
    recent_prs: int = 0
    recent_issues: int = 0
    recent_active_days: int = 0
    last_active: str = ""
    partial: list[str] = Field(default=[], description="Parts of the data that could not be fetched")


class GithubNarrative(BaseModel):
    """Nova-written analysis of the collected GitHub metrics."""

    overall_summary: str = Field(description="2-3 sentence factual overview of the public GitHub presence")
    technical_strengths: list[str] = Field(description="3-5 strengths supported by the metrics")
    project_insights: list[str] = Field(description="Observations about notable repositories")
    contribution_summary: str = Field(description="2-3 sentences on commits, PRs, issues and recent activity")
    areas_requiring_review: list[str] = Field(
        description="Neutral points for a human to verify in an interview; empty if none. Not a verdict."
    )
    data_limitations: list[str] = Field(
        description="Caveats, e.g. private work is invisible, partial data; empty if none"
    )


class GithubAnalysisReport(BaseModel):
    metrics: GithubMetrics
    narrative: GithubNarrative
    generated_at: float = Field(default_factory=time.time)


class GithubRecord(BaseModel):
    """Stored per candidate. status 'skipped' is never stored: no URL means no record."""

    job_id: str
    cand_id: str
    username: str
    status: Literal["pending", "done", "rate_limited", "not_found", "error"] = "pending"
    message: str = ""
    report: Optional[GithubAnalysisReport] = None
    pdf_key: str = ""
    json_key: str = ""
    updated_at: float = Field(default_factory=time.time)


class GithubView(BaseModel):
    """What the dashboard sees. 'skipped' = no GitHub URL in the resume (no record is stored)."""

    status: Literal["skipped", "pending", "done", "rate_limited", "not_found", "error"]
    username: str = ""
    profile_url: str = ""
    message: str = ""
    report: Optional[GithubAnalysisReport] = None
    updated_at: Optional[float] = None


# ---------- API models ----------

class CandidateReport(BaseModel):
    id: str
    filename: str
    status: Literal["pending", "processing", "done", "error"] = "pending"
    # Which agent is currently working on this candidate (while processing)
    stage: Optional[Literal["resume", "matching", "report"]] = None
    error: Optional[str] = None
    resume: Optional[ResumeProfile] = None
    match: Optional[MatchResult] = None
    narrative: Optional[ReportNarrative] = None
    # GitHub username found in the resume (empty if none). Informational only; never used for scoring.
    github_url: str = ""
    # Storage key of the uploaded resume (opaque to clients)
    file_key: str = ""
    # Upload order, used to keep queue display stable
    index: int = 0
    # Reasons to double-check this result, or notes on how it was produced
    flags: list[QualityFlag] = []


class ScoringRules(BaseModel):
    """HR-controlled knobs for the code-side score. Defaults reproduce the built-in scoring exactly."""

    # relative importance of each part (re-balanced automatically; parts a job doesn't use are left out)
    weight_skills: int = Field(default=45, ge=0, le=100)
    weight_experience: int = Field(default=30, ge=0, le=100)
    weight_must_haves: int = Field(default=15, ge=0, le=100)
    weight_education: int = Field(default=10, ge=0, le=100)
    # lowest score for each recommendation
    strong_min: int = Field(default=80, ge=3, le=100)
    shortlist_min: int = Field(default=65, ge=2, le=99)
    maybe_min: int = Field(default=45, ge=1, le=98)
    nice_bonus_max: int = Field(default=5, ge=0, le=15)
    partial_credit_pct: int = Field(default=50, ge=0, le=90)
    enforce_must_have_caps: bool = True
    enforce_core_skills_cap: bool = True
    discount_unrelated_years: bool = True
    penalize_below_seniority: bool = True
    borderline_margin: int = Field(default=3, ge=0, le=10)


class ScreeningPolicy(BaseModel):
    """HR-chosen settings that steer the screening agents and the score. Defaults change nothing."""

    strictness: Literal["lenient", "balanced", "strict"] = "balanced"
    credit_related_skills: bool = True
    education: Literal["flexible", "default", "degree_required"] = "default"
    thoroughness: Literal["fast", "standard", "thorough"] = "standard"
    priorities: list[Literal["hands_on_depth", "recent_work", "leadership", "projects", "domain_experience"]] = []
    ignore: list[Literal["employment_gaps", "college_prestige", "location", "job_hopping", "certifications"]] = []
    custom_criteria: list[str] = Field(default=[], max_length=10)
    custom_restrictions: list[str] = Field(default=[], max_length=10)
    scoring: ScoringRules = ScoringRules()
    report_tone: Literal["concise", "detailed"] = "concise"
    report_audience: Literal["hr", "hiring_manager"] = "hr"
    report_language: Literal["English", "Hindi", "Marathi", "Spanish", "French", "German"] = "English"
    question_mix: Literal["balanced", "technical", "behavioral"] = "balanced"
    question_difficulty: Literal["easier", "standard", "harder"] = "standard"


class JobState(BaseModel):
    id: str
    created_at: float = Field(default_factory=time.time, description="Unix seconds")
    status: Literal["processing", "done", "error"] = "processing"
    error: Optional[str] = None
    total: int = 0
    completed: int = 0
    role_id: Optional[str] = None
    role_title: Optional[str] = None
    # Rule set chosen for this screening. `policy` is a snapshot taken at start, so later edits to the rule set
    # never change a screening that is already running. None = the default AI rules.
    rule_set_id: Optional[str] = None
    rule_set_name: Optional[str] = None
    policy: Optional[ScreeningPolicy] = None
    job_profile: Optional[JobProfile] = None
    candidates: list[CandidateReport] = []


class LibraryCandidate(BaseModel):
    """A screened candidate plus the screening it came from (candidate library rows)."""
    job_id: str
    job_status: Literal["processing", "done", "error"]
    role_id: Optional[str] = None
    role_title: str = ""
    created_at: float
    candidate: CandidateReport
class PolicyView(BaseModel):
    policy: ScreeningPolicy
    summary: list[str]


class RuleSet(BaseModel):
    """A named, saved screening policy that HR can pick when starting a screening."""
    id: str
    name: str
    policy: ScreeningPolicy = ScreeningPolicy()
    summary: list[str] = []
    created_at: float = Field(default_factory=time.time)
    updated_at: float = Field(default_factory=time.time)


class RuleSetIn(BaseModel):
    name: str = Field(min_length=2, max_length=60)
    policy: ScreeningPolicy = ScreeningPolicy()

    @field_validator("name", mode="before")
    @classmethod
    def _strip(cls, v):
        return v.strip() if isinstance(v, str) else v


class ChatMessage(BaseModel):
    role: Literal["user", "assistant"]
    content: str = Field(max_length=4000)


class ChatRequest(BaseModel):
    """The whole conversation so far (the server keeps no chat state); the last message is the new question."""
    messages: list[ChatMessage] = Field(min_length=1, max_length=40)


class ChatReply(BaseModel):
    reply: str


# ---------- Job roles (saved job descriptions) ----------

class JobRole(BaseModel):
    id: str
    title: str
    department: str = ""
    jd_text: str
    profile: JobProfile
    created_at: float = Field(default_factory=time.time)
    updated_at: float = Field(default_factory=time.time)


class RoleIn(BaseModel):
    title: str = Field(min_length=2, max_length=120)
    department: str = Field(default="", max_length=80)

    @field_validator("title", "department", mode="before")
    @classmethod
    def _strip(cls, v):
        # Length rules apply to the trimmed text, so "   " is not a title.
        return v.strip() if isinstance(v, str) else v
    # Exactly one of these provides the JD (on update, both may be omitted to keep the current JD)
    jd_text: Optional[str] = Field(default=None, max_length=60000)
    jd_key: Optional[str] = Field(default=None, max_length=400)


# ---------- Uploads + screening requests ----------

class UploadFileIn(BaseModel):
    name: str = Field(min_length=1, max_length=255)
    size: int = Field(ge=1)


class UploadRequest(BaseModel):
    files: list[UploadFileIn] = Field(min_length=1, max_length=201)


class UploadTicket(BaseModel):
    name: str
    key: str
    url: str
    headers: dict[str, str]


class ResumeRef(BaseModel):
    key: str = Field(max_length=400)
    filename: str = Field(max_length=255)


class ScreenRequest(BaseModel):
    # One JD source: a saved role, pasted text, or an uploaded file
    role_id: Optional[str] = None
    jd_text: Optional[str] = Field(default=None, max_length=60000)
    jd_key: Optional[str] = Field(default=None, max_length=400)
    resumes: list[ResumeRef] = Field(min_length=1)
    # Optional saved rule set to screen with (omit = the default AI rules)
    rule_set_id: Optional[str] = Field(default=None, max_length=40)


# ---------- TA Candidate module (person records; separate from screening results) ----------

TASource = Literal["linkedin", "naukri", "indeed", "referral", "website", "email", "agency", "walk_in", "other"]
TAGender = Literal["male", "female", "other", "unspecified"]


class CandidateEducationItem(BaseModel):
    qualification: str = Field(default="", max_length=200)
    university: str = Field(default="", max_length=200)
    specialization: str = Field(default="", max_length=200)
    passing_year: str = Field(default="", max_length=20)


class CandidateExperienceItem(BaseModel):
    company: str = Field(default="", max_length=200)
    designation: str = Field(default="", max_length=200)
    start_date: str = Field(default="", max_length=30)
    end_date: str = Field(default="", max_length=30)
    description: str = Field(default="", max_length=2000)


class CandidateDocument(BaseModel):
    """A stored file (resume or other). Exactly one resume document is marked current."""
    id: str
    name: str = Field(max_length=255)
    storage_key: str = Field(max_length=400)
    file_type: str = ""
    file_size: int = 0
    kind: Literal["resume", "other"] = "resume"
    uploaded_by: str = ""
    uploaded_at: float = Field(default_factory=time.time)


class CandidateNote(BaseModel):
    """Internal HR note. Never shown to candidates."""
    id: str
    note: str = Field(min_length=1, max_length=4000)
    created_by: str = ""
    created_at: float = Field(default_factory=time.time)


class CandidateActivity(BaseModel):
    """One auditable action on a candidate record."""
    id: str
    action: Literal["created", "updated", "status_changed", "resume_uploaded", "resume_replaced",
                    "verified", "starred", "unstarred", "note_added", "document_added"]
    detail: str = Field(default="", max_length=400)
    performed_by: str = ""
    created_at: float = Field(default_factory=time.time)


class TACandidate(BaseModel):
    """One person. Exists independently of any job or application (Applications module links to it)."""
    id: str
    code: str                                  # human-readable business id, e.g. CAN-1001
    first_name: str = Field(min_length=1, max_length=100)
    last_name: str = Field(default="", max_length=100)
    email: str = Field(min_length=3, max_length=320)
    phone: str = Field(default="", max_length=40)
    alternate_phone: str = Field(default="", max_length=40)
    location: str = Field(default="", max_length=200)
    current_company: str = Field(default="", max_length=200)
    current_designation: str = Field(default="", max_length=200)
    total_experience_years: Optional[float] = Field(default=None, ge=0, le=60)
    relevant_experience_years: Optional[float] = Field(default=None, ge=0, le=60)
    notice_period_days: Optional[int] = Field(default=None, ge=0, le=365)
    date_of_birth: str = Field(default="", max_length=20)
    gender: TAGender = "unspecified"
    current_salary: Optional[float] = Field(default=None, ge=0)
    expected_salary: Optional[float] = Field(default=None, ge=0)
    linkedin_url: str = Field(default="", max_length=400)
    github_url: str = Field(default="", max_length=400)
    portfolio_url: str = Field(default="", max_length=400)
    source: TASource = "other"
    skills: list[str] = Field(default=[], max_length=100)
    education: list[CandidateEducationItem] = Field(default=[], max_length=20)
    experience: list[CandidateExperienceItem] = Field(default=[], max_length=30)
    created_by: str = ""
    created_at: float = Field(default_factory=time.time)
    updated_at: float = Field(default_factory=time.time)
    documents: list[CandidateDocument] = Field(default=[], max_length=50)
    notes: list[CandidateNote] = Field(default=[], max_length=500)
    activity: list[CandidateActivity] = Field(default=[], max_length=2000)

    @field_validator("email", "first_name", "phone", "location", "current_company", "current_designation",
                     mode="before")
    @classmethod
    def _strip(cls, v):
        return v.strip() if isinstance(v, str) else v


class TACandidateIn(BaseModel):
    """Create/update payload. On update, omitted optional fields keep their stored values."""
    first_name: str = Field(min_length=1, max_length=100)
    last_name: str = Field(default="", max_length=100)
    email: str = Field(min_length=3, max_length=320)
    phone: str = Field(default="", max_length=40)
    alternate_phone: str = Field(default="", max_length=40)
    location: str = Field(default="", max_length=200)
    current_company: str = Field(default="", max_length=200)
    current_designation: str = Field(default="", max_length=200)
    total_experience_years: Optional[float] = Field(default=None, ge=0, le=60)
    relevant_experience_years: Optional[float] = Field(default=None, ge=0, le=60)
    notice_period_days: Optional[int] = Field(default=None, ge=0, le=365)
    date_of_birth: str = Field(default="", max_length=20)
    gender: TAGender = "unspecified"
    current_salary: Optional[float] = Field(default=None, ge=0)
    expected_salary: Optional[float] = Field(default=None, ge=0)
    linkedin_url: str = Field(default="", max_length=400)
    github_url: str = Field(default="", max_length=400)
    portfolio_url: str = Field(default="", max_length=400)
    source: TASource = "other"
    skills: list[str] = Field(default=[], max_length=100)
    education: list[CandidateEducationItem] = Field(default=[], max_length=20)
    experience: list[CandidateExperienceItem] = Field(default=[], max_length=30)
    # Required on create (the API refuses a candidate without a resume); ignored on update.
    resume: Optional["TAAddDocument"] = None

    @field_validator("email", "first_name", "phone", "location", "current_company", "current_designation",
                     "linkedin_url", "github_url", "portfolio_url", mode="before")
    @classmethod
    def _strip(cls, v):
        return v.strip() if isinstance(v, str) else v


class TACandidateDraft(BaseModel):
    """Resume-extraction result shown to HR for review. Nothing is saved from this path."""
    first_name: str = ""
    last_name: str = ""
    email: str = ""
    phone: str = ""
    location: str = ""
    current_company: str = ""
    current_designation: str = ""
    total_experience_years: Optional[float] = None
    linkedin_url: str = ""
    github_url: str = ""
    skills: list[str] = []
    education: list[CandidateEducationItem] = []
    experience: list[CandidateExperienceItem] = []
    # Field names the resume did not contain (the UI highlights them and asks HR to fill them in).
    missing_fields: list[str] = []
    # Field names the model returned but that could not be verified against the resume text.
    unverified_fields: list[str] = []


class TADuplicateMatch(BaseModel):
    match: Optional[Literal["exact_email", "exact_phone", "possible"]] = None
    candidate: Optional[TACandidate] = None


class TAAddDocument(BaseModel):
    name: str = Field(min_length=1, max_length=255)
    storage_key: str = Field(min_length=1, max_length=400)
    file_type: str = Field(default="", max_length=100)
    file_size: int = Field(default=0, ge=0)
    kind: Literal["resume", "other"] = "resume"


TACandidateIn.model_rebuild()


class TAParseCvRequest(BaseModel):
    cv_key: str = Field(min_length=1, max_length=400)


class TAParseCvReply(BaseModel):
    draft: TACandidateDraft
    duplicate: TADuplicateMatch = TADuplicateMatch()


class TANoteIn(BaseModel):
    note: str = Field(min_length=1, max_length=4000)


class TAFavoriteIn(BaseModel):
    note: str = Field(default="", max_length=400)


class TACandidateList(BaseModel):
    items: list[TACandidate]
    total: int
    page: int
    page_size: int


class TACandidateStats(BaseModel):
    total: int
    new_this_week: int
    starred: int
    # Application-stage counts are owned by the Application Management module; None until it is connected.
    in_process: Optional[int] = None
    rejected: Optional[int] = None
    hired: Optional[int] = None


class TAApplicationsView(BaseModel):
    """Applications for one candidate, served by the Application Management module."""
    items: list[dict] = []
    message: str = "The Application Management module is not connected yet."
