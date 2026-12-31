export type Recommendation = "Strong Shortlist" | "Shortlist" | "Maybe" | "Reject";
export type MatchLevel = "Excellent" | "Good" | "Fair" | "Poor";

export interface JobProfile {
  role_title: string;
  seniority: string;
  summary: string;
  required_skills: string[];
  nice_to_have_skills: string[];
  min_years_experience: number | null;
  education_requirements: string[];
  responsibilities: string[];
  must_haves: string[];
}

export interface WorkItem {
  title: string;
  company: string;
  duration: string;
  highlights: string[];
}

export interface EducationItem {
  degree: string;
  institution: string;
  year: string;
}

export interface Resume {
  candidate_name: string;
  email: string;
  phone: string;
  summary: string;
  total_years_experience: number;
  skills: string[];
  work_experience: WorkItem[];
  education: EducationItem[];
  projects: string[];
  certifications: string[];
}

export interface RequirementAssessment {
  requirement: string;
  kind: "required_skill" | "must_have" | "nice_to_have";
  status: "met" | "partial" | "not_met";
  evidence: string;
  /** False when the AI credited it but the resume text didn't support it (counted as not met). */
  verified: boolean;
}

export interface ScoreBreakdown {
  skills_pct: number | null;
  must_haves_pct: number | null;
  experience_pct: number | null;
  education_pct: number | null;
  nice_to_have_bonus: number;
  raw_score: number;
  caps_applied: string[];
}

export interface QualityFlag {
  code: string;
  message: string;
  /** "review" = a person should double-check this result */
  level: "info" | "review";
}

export interface Match {
  /** Older results don't have these two */
  requirements?: RequirementAssessment[];
  breakdown?: ScoreBreakdown | null;
  match_score: number;
  match_level: MatchLevel;
  skills_match_pct: number;
  experience_match_pct: number;
  matched_skills: string[];
  missing_skills: string[];
  experience_assessment: string;
  strengths: string[];
  gaps: string[];
}

export interface Narrative {
  candidate_summary: string;
  recommendation: Recommendation;
  recommendation_rationale: string;
}

export type CandidateStage = "resume" | "matching" | "report";

export interface Candidate {
  id: string;
  filename: string;
  status: "pending" | "processing" | "done" | "error";
  stage: CandidateStage | null;
  error: string | null;
  resume: Resume | null;
  match: Match | null;
  narrative: Narrative | null;
  /** GitHub profile found in the resume ("" if none). Informational only, never part of the score. */
  github_url?: string;
  /** Reasons to double-check this result, and notes on how it was produced. */
  flags?: QualityFlag[];
}

// ------------------------------------------------------------------ GitHub analysis (optional)

export interface GithubLanguage {
  name: string;
  pct: number;
}

export interface GithubRepo {
  name: string;
  description: string;
  language: string;
  stars: number;
  forks: number;
  pushed_at: string;
  url: string;
}

export interface GithubMetrics {
  username: string;
  profile_url: string;
  name: string;
  bio: string;
  account_created: string;
  public_repos: number;
  original_repos: number;
  forked_repos: number;
  followers: number;
  total_stars: number;
  languages: GithubLanguage[];
  top_repos: GithubRepo[];
  commits_total: number | null;
  prs_total: number | null;
  prs_merged: number | null;
  issues_total: number | null;
  recent_events: number;
  recent_pushes: number;
  recent_prs: number;
  recent_issues: number;
  recent_active_days: number;
  last_active: string;
  partial: string[];
}

export interface GithubNarrative {
  overall_summary: string;
  technical_strengths: string[];
  project_insights: string[];
  contribution_summary: string;
  areas_requiring_review: string[];
  data_limitations: string[];
}

export type GithubStatus = "skipped" | "pending" | "done" | "rate_limited" | "not_found" | "error";

export interface GithubView {
  status: GithubStatus;
  username: string;
  profile_url: string;
  message: string;
  report: { metrics: GithubMetrics; narrative: GithubNarrative; generated_at: number } | null;
  updated_at: number | null;
}

/** A candidate that has finished all four agents. */
export type ScoredCandidate = Candidate & { resume: Resume; match: Match; narrative: Narrative };

export interface JobRole {
  id: string;
  title: string;
  department: string;
  jd_text: string;
  profile: JobProfile;
  /** Unix seconds */
  created_at: number;
  updated_at: number;
}

export interface RoleInput {
  title: string;
  department: string;
  jd_text?: string;
  jd_key?: string;
}

/** Where the job description for a screening comes from. */
export type JdSource = { role_id: string } | { jd_text: string } | { jd_key: string };

export interface ResumeRef {
  key: string;
  filename: string;
}

export interface Job {
  id: string;
  /** Unix seconds */
  created_at: number;
  role_id: string | null;
  role_title: string | null;
  /** Saved rule set this screening ran with (null = the default AI rules) */
  rule_set_id: string | null;
  rule_set_name: string | null;
  status: "processing" | "done" | "error";
  error: string | null;
  total: number;
  completed: number;
  job_profile: JobProfile | null;
  candidates: Candidate[];
}

/** A screened candidate plus the screening it belongs to (candidate library). */
export interface LibraryCandidate {
  job_id: string;
  job_status: Job["status"];
  role_id: string | null;
  role_title: string;
  /** Unix seconds when the screening started */
  created_at: number;
  candidate: Candidate;
}

/** HR-chosen settings that steer the screening agents and the score (never raw prompts). */
export type IgnoreFactor = "employment_gaps" | "college_prestige" | "location" | "job_hopping" | "certifications";
export type Priority = "hands_on_depth" | "recent_work" | "leadership" | "projects" | "domain_experience";
export interface ScoringRules {
  weight_skills: number;
  weight_experience: number;
  weight_must_haves: number;
  weight_education: number;
  strong_min: number;
  shortlist_min: number;
  maybe_min: number;
  nice_bonus_max: number;
  partial_credit_pct: number;
  enforce_must_have_caps: boolean;
  enforce_core_skills_cap: boolean;
  discount_unrelated_years: boolean;
  penalize_below_seniority: boolean;
  borderline_margin: number;
}
export interface ScreeningPolicy {
  strictness: "lenient" | "balanced" | "strict";
  credit_related_skills: boolean;
  education: "flexible" | "default" | "degree_required";
  thoroughness: "fast" | "standard" | "thorough";
  priorities: Priority[];
  ignore: IgnoreFactor[];
  custom_criteria: string[];
  custom_restrictions: string[];
  scoring: ScoringRules;
  report_tone: "concise" | "detailed";
  report_audience: "hr" | "hiring_manager";
  report_language: "English" | "Hindi" | "Marathi" | "Spanish" | "French" | "German";
  question_mix: "balanced" | "technical" | "behavioral";
  question_difficulty: "easier" | "standard" | "harder";
}
export interface PolicyView {
  policy: ScreeningPolicy;
  summary: string[];
}

/** A named, saved set of AI rules HR can pick when starting a screening. */
export interface RuleSet {
  id: string;
  name: string;
  policy: ScreeningPolicy;
  /** Plain-English description of the rules */
  summary: string[];
  /** Unix seconds */
  created_at: number;
  updated_at: number;
}


// ------------------------------------------------------------------ TA Candidate module

export type TASource =
  | "linkedin" | "naukri" | "indeed" | "referral" | "website" | "email" | "agency" | "walk_in" | "other";
export type TAGender = "male" | "female" | "other" | "unspecified";

export interface TAEducationItem {
  qualification: string;
  university: string;
  specialization: string;
  passing_year: string;
}

export interface TAExperienceItem {
  company: string;
  designation: string;
  start_date: string;
  end_date: string;
  description: string;
}

export interface TADocument {
  id: string;
  name: string;
  storage_key: string;
  file_type: string;
  file_size: number;
  kind: "resume" | "other";
  uploaded_by: string;
  uploaded_at: number;
}

export interface TANote {
  id: string;
  note: string;
  created_by: string;
  created_at: number;
}

export interface TAActivity {
  id: string;
  action: string;
  detail: string;
  performed_by: string;
  created_at: number;
}

export interface TACandidate {
  id: string;
  code: string;
  first_name: string;
  last_name: string;
  email: string;
  phone: string;
  alternate_phone: string;
  location: string;
  current_company: string;
  current_designation: string;
  total_experience_years: number | null;
  relevant_experience_years: number | null;
  notice_period_days: number | null;
  date_of_birth: string;
  gender: TAGender;
  current_salary: number | null;
  expected_salary: number | null;
  linkedin_url: string;
  github_url: string;
  portfolio_url: string;
  source: TASource;
  skills: string[];
  education: TAEducationItem[];
  experience: TAExperienceItem[];
  created_by: string;
  created_at: number;
  updated_at: number;
  documents: TADocument[];
  notes: TANote[];
  activity: TAActivity[];
}

export interface TACandidateInput {
  first_name: string;
  last_name: string;
  email: string;
  phone: string;
  alternate_phone?: string;
  location: string;
  current_company: string;
  current_designation: string;
  total_experience_years: number | null;
  relevant_experience_years?: number | null;
  notice_period_days?: number | null;
  date_of_birth?: string;
  gender?: TAGender;
  current_salary?: number | null;
  expected_salary?: number | null;
  linkedin_url?: string;
  github_url?: string;
  portfolio_url?: string;
  source: TASource;
  skills: string[];
  education?: TAEducationItem[];
  experience?: TAExperienceItem[];
  /** Required on create: the resume uploaded before submitting (the API refuses creation without it). */
  resume?: { name: string; storage_key: string; file_type: string; file_size: number; kind: "resume" | "other" };
}

export interface TACandidateDraft {
  first_name: string;
  last_name: string;
  email: string;
  phone: string;
  location: string;
  current_company: string;
  current_designation: string;
  total_experience_years: number | null;
  linkedin_url: string;
  github_url: string;
  skills: string[];
  education: TAEducationItem[];
  experience: TAExperienceItem[];
  missing_fields: string[];
  unverified_fields: string[];
}

export interface TADuplicateMatch {
  match: "exact_email" | "exact_phone" | "possible" | null;
  candidate: TACandidate | null;
}

export interface TAParseCvReply {
  draft: TACandidateDraft;
  duplicate: TADuplicateMatch;
}

export interface TACandidatePage {
  items: TACandidate[];
  total: number;
  page: number;
  page_size: number;
}

export interface TACandidateStats {
  total: number;
  new_this_week: number;
  starred: number;
  in_process: number | null;
  rejected: number | null;
  hired: number | null;
}

/** Job picker row, matching the Job Management module's agreed GET /api/ta/jobs?status=open contract. */
export interface TAJobLite {
  id: string;
  title: string;
  department: string;
  experience: string;
  location: string;
  status: string;
}

/** Per-candidate outcome from the Application module's bulk-create endpoint. */
export interface TAAssignResult {
  candidate_id: string;
  result: "created" | "already_applied" | "failed";
  reason?: string;
}

export interface TAApplicationsView {
  items: Record<string, unknown>[];
  message: string;
}
