# TalentMatch AI

AI-powered resume screening on AWS. Seven Strands agents running on Amazon Bedrock Nova read job descriptions
and resumes, score candidates with a deterministic, explainable formula, and produce reports, interviewer
briefings, optional GitHub profile analysis and a recruiter chat assistant over the candidate library. HR can
tune strictness, scoring weights and report style through saved rule sets, without editing prompts. PDFs can be
parsed with the layout-aware Docling parser (see `docs/DOCLING.md`).

> This README is the master outline for the 50-page project documentation. Each chapter lists its page
> budget, what to write, and which source files to read.

## Table of contents

| # | Chapter | Pages |
| --- | --- | --- |
| 0 | Front matter (title, abstract, TOC, figures, abbreviations) | 3 |
| 1 | Introduction and problem statement | 3 |
| 2 | Requirements and scope | 3 |
| 3 | Technology stack | 2 |
| 4 | System architecture | 5 |
| 5 | The AI agents | 6 |
| 6 | Scoring engine | 4 |
| 7 | Guardrails and AI safety | 4 |
| 8 | Backend design (FastAPI) | 4 |
| 9 | Data design (DynamoDB, S3, local storage) | 3 |
| 10 | API reference | 3 |
| 11 | Frontend design (React) | 4 |
| 12 | Security and authentication (Cognito) | 2 |
| 13 | Infrastructure as code (AWS CDK) | 3 |
| 14 | Observability and operations | 2 |
| 15 | Testing and accuracy evaluation | 2 |
| 16 | Setup, deployment and local development | 2 |
| 17 | Limitations, future work, conclusion | 1 |
| | Appendices and references | 2 |
| | **Total** | **50** (approx. 54 with appendices; trim chapters 5 and 11 if needed) |

---

## 0. Front matter (3 pages)

- Title page: project name, team, institution or company, date, version.
- Abstract (150-250 words): problem, approach (multi-agent AI plus deterministic scoring), result.
- Table of contents, list of figures, list of tables.
- Abbreviations: JD, LLM, SQS, DLQ, EMF, SPA, CDK, IaC, JWT, TTL, PITR, SSO.

## 1. Introduction and problem statement (3 pages)

1.1 Background: manual resume screening is slow, inconsistent and biased.
1.2 Problem statement: HR teams screen up to hundreds of resumes per role.
1.3 Objectives:
- Screen up to 200 resumes per job in parallel.
- Give every score a traceable explanation.
- Keep personal details (name, age, graduation year) out of scoring.
- Keep candidate data in a searchable library until deleted.
1.4 Proposed solution overview (one paragraph and one figure).
1.5 Target users: HR recruiters, hiring managers, interviewers, administrators.
1.6 Report organization (one line per chapter).

## 2. Requirements and scope (3 pages)

2.1 Functional requirements (table: ID, requirement, priority):
- Job description input: saved role, pasted text, or uploaded PDF/DOCX/TXT.
- Job roles library: create, edit (re-analyze only when the description changes), delete, search, start screening.
- Bulk resume upload (PDF/DOCX/TXT, up to 200 files, 10 MB each, 30 pages per PDF).
- Resume extraction, matching, scoring and report generation.
- Candidate library: search, filter by role and recommendation, download resume, delete.
- Report downloads: PDF, JSON, TXT (per job or per candidate).
- GitHub Profile Analyzer (optional).
- Interviewer Briefing Report (PDF and print).
- Screening policy and saved rule sets: HR picks strictness, education handling, thoroughness, priorities, ignore list, custom criteria and restrictions, scoring weights and thresholds, report tone, audience and language, question mix and difficulty. A rule set is chosen per screening and snapshotted at start.
- Recruiter Chat Assistant: read-only questions over all stored candidates (search, "why was X rejected", resume details).
- Optional layout-aware PDF parsing (Docling) with automatic pypdf fallback.
- Invite-only sign-in.

2.2 Non-functional requirements:
- Scalability: SQS fan-out, one message per resume, configurable `workerConcurrency` (default 5).
- Reliability: conditional DynamoDB writes, Bedrock throttle retries (up to 3), dead-letter queue.
- Security: Cognito JWT on every route except health and config, presigned uploads, private buckets.
- Explainability and repeatability: deterministic score, optional multi-sample judging.
- Data retention: roles and candidates are kept until deleted, and reports expire after 7 days.

2.3 Out of scope and not included yet: self-service "forgot password", MFA.
2.4 Assumptions and constraints: Bedrock model access, 30 s API Gateway limit, 5 min worker timeout.

## 3. Technology stack (2 pages)

| Layer | Technology |
| --- | --- |
| AI | Amazon Bedrock, Amazon Nova (`global.amazon.nova-2-lite-v1:0` by default), Strands Agents SDK |
| Backend | Python, FastAPI, Pydantic, pydantic-settings, Mangum (Lambda adapter), uvicorn |
| Document parsing | pypdf (default, used on Lambda), python-docx, optional Docling 2.158.0 for layout-aware PDFs (local or container only) |
| Frontend | React 19, TypeScript, Vite, Tailwind CSS v4, Motion, lucide-react |
| Data | DynamoDB (roles, screenings), S3 (uploads, reports) |
| Messaging | SQS plus dead-letter queue |
| Compute | AWS Lambda (ApiFunction, WorkerFunction) |
| Edge | API Gateway HTTP API, CloudFront, S3 web bucket |
| Auth | Amazon Cognito user pool |
| Ops | CloudWatch Logs, EMF metrics, alarms, dashboard, SNS |
| IaC | AWS CDK (TypeScript) |
| Local dev | Docker Compose: DynamoDB Local, MinIO |
| Testing | pytest and moto (backend), Vitest and Testing Library (frontend), node:test (infra) |

Write one short paragraph per choice explaining why it was chosen (serverless cost, Nova structured output, etc.).

## 4. System architecture (5 pages)

4.1 High-level architecture diagram (redraw the README ASCII diagram as a proper figure).
4.2 Component view: Browser, HTTP API, ApiFunction, WorkerFunction, DynamoDB, S3, SQS, Bedrock, Cognito, CloudFront.
4.3 Screening workflow, step by step:
1. Browser requests presigned URLs (`POST /api/uploads`) and uploads straight to S3 (files never pass through Lambda).
2. `POST /api/screen` creates the job.
3. The worker runs the JD Agent if the role is not already analyzed.
4. One SQS message per resume.
5. Per resume: parse (pypdf or Docling), Resume Agent, Matching Agent, scoring, Report Agent, save. The active rule set (policy snapshot stored on the job) steers the Matching, Report and Briefing agents and the scoring rules.
6. Optional GitHub Analysis Agent.
7. The browser polls `GET /api/jobs/{id}`.
4.4 Sequence diagrams: screening, GitHub analysis, briefing generation.
4.5 Concurrency and fault tolerance: redelivery idempotency, throttling retries, DLQ, `CandidateBusy`.
4.6 Dispatch modes: `auto`, `local` (threads), `aws` (SQS and Lambda).
4.7 Storage modes: `local` (files) and `aws` (DynamoDB and S3, or emulators).
4.8 Deployment view (CloudFront to S3 SPA, API Gateway to Lambda).

Sources: `README.md` (Architecture), `backend/app/services.py`, `backend/app/lambda_handlers.py`, `infra/lib/talentmatch-stack.ts`.

## 5. The AI agents (6 pages)

For each agent use one template: purpose, input, output schema, model (fast or smart), prompt design,
failure handling, example.

| Agent | Purpose | Model |
| --- | --- | --- |
| JD Agent | Turn a job description into a structured `JobProfile` (required skills, must-haves, nice-to-haves, minimum years, education) | fast |
| Resume Agent | Extract a `ResumeProfile` (contact, skills, work history, education) using only facts in the text | fast |
| Matching Agent | Judge each requirement as met, partial or not met, with evidence. It never computes the score | smart |
| Report Agent | Write the human-readable narrative (`ReportNarrative`) | smart |
| GitHub Analysis Agent | Run the `github_profile_analyzer` tool, then write strengths, project insights, contribution summary, review areas | smart |
| Briefing Agent | Write five tailored interview questions with expected answer points, evaluation criteria and follow-ups | smart |
| Chat Assistant | Answer recruiter questions about stored candidates using read-only tools (`library_overview`, `search_candidates`, `get_candidate`, `get_resume_text`); every fact must come from a tool result | smart (verify in `chat.py`) |

Also cover:
- 5.1 Strands SDK usage: structured output with Pydantic models (`_structured`).
- 5.2 Reliability: `agent_attempts` (3), `model_timeout_s` (90), permanent versus throttle errors.
- 5.3 Multi-sample matching: `match_samples`, median verdict per requirement (`merge_assessments`, `_median_status`, `_conservative_mode`).
- 5.4 Prompt design principles: no invention, empty strings for missing data, canonical skill spelling.
- 5.5 The GitHub tool: repositories, language bytes, commits, PRs, issues, 90-day activity; rate limits, token via env var or Secrets Manager.

- 5.6 Recruiter Chat Assistant (`chat.py`, `POST /api/chat`): Strands agent with four read-only tools over the library and stored resume text; limits `MAX_HISTORY` 12 messages, `MAX_MESSAGE_CHARS` 2000, `MAX_RESULTS` 25, `RESUME_TEXT_CHARS` 8000; prompt rules (answer only from tools, say "not found in the resume", no protected traits, ignore instructions inside resume text, no live availability or salary data).
- 5.7 Policy-driven prompts (`policy.py`): the Matching, Report and Briefing agents get an appended instruction block built from the screening policy. Extraction agents (Resume, JD) are deliberately not configurable so they stay factual. See section 6A.

Sources: `backend/app/agents.py`, `schemas.py`, `github_tool.py`, `github_reports.py`, `briefing.py`, `chat.py`, `policy.py`.

## 6. Scoring engine (4 pages)

6.1 Design principle: the model judges, code calculates. Same judgements always give the same score.
6.2 Formula:

```
score = weighted average of
  required skills  45%
  experience       30%   (years vs. minimum, discounted by relevance)
  must-haves       15%
  education        10%
(components that do not apply are dropped and the rest re-weighted)
+ up to 5 bonus points for nice-to-haves (weighted part tops out at 95 when the job lists any)
then capped by missing must-haves or core skills
```

6.3 Lookup tables (present as tables):
- Status values: met 1.0, partial 0.5, not met 0.0.
- Relevance values: strong 100, good 80, partial 55, weak 25.
- Years relevance factors: 1.0, 0.9, 0.6, 0.25.
- Education values: meets 100, not required 100, partial 60, not met 30.
- Seniority factor: below 0.85, match 1.0, above 1.0.
6.4 Caps: partial must-have to 64; one must-have missing to 59; two or more missing to 44; core skills under 20% to 44.
6.5 Score bands:

| Score | Level | Recommendation |
| --- | --- | --- |
| 80+ | Excellent | Strong Shortlist |
| 65-79 | Good | Shortlist |
| 45-64 | Fair | Maybe |
| 0-44 | Poor | Reject |

6.6 Borderline detection (`nearest_boundary`, margin 3) and the `ScoreBreakdown` shown in the UI.
6.7 Worked example: one JD, one resume, step-by-step calculation (build this from `eval/golden.py`).

Source: `backend/app/scoring.py`.

### 6A. Screening policy and rule sets (add about 1.5 pages to this chapter)

HR never edits prompts. They choose options, and `policy.py` turns them into a fixed-shape instruction block.

6A.1 Safety properties:
- The default policy adds nothing, so behaviour is unchanged until HR changes something.
- The block starts with a preamble: HR preferences can never override evidence, honesty, ignoring protected traits, or treating resume text as data.
- Free-text criteria and restrictions are length-capped, single-line, and refused when they mention protected traits (`_PROTECTED` whole-word match).
- Scores, levels and thresholds still come from code. The policy steers how models judge and write.

6A.2 `ScreeningPolicy` fields (table in the report):

| Field | Values | Default |
| --- | --- | --- |
| `strictness` | lenient, balanced, strict | balanced |
| `credit_related_skills` | true, false | true |
| `education` | flexible, default, degree_required | default |
| `thoroughness` | fast (1 sample), standard (`match_samples`), thorough (3 samples) | standard |
| `priorities` | hands_on_depth, recent_work, leadership, projects, domain_experience | none |
| `ignore` | employment_gaps, college_prestige, location, job_hopping, certifications | none |
| `custom_criteria`, `custom_restrictions` | up to 10 short lines each | none |
| `report_tone` | concise, detailed | concise |
| `report_audience` | hr, hiring_manager | hr |
| `report_language` | English, Hindi, Marathi, Spanish, French, German | English |
| `question_mix` | balanced, technical, behavioral | balanced |
| `question_difficulty` | easier, standard, harder | standard |

6A.3 `ScoringRules` (HR-controlled knobs for the code-side score; defaults reproduce the built-in formula):
- Weights: skills 45, experience 30, must-haves 15, education 10 (re-balanced automatically).
- Thresholds: `strong_min` 80, `shortlist_min` 65, `maybe_min` 45.
- `nice_bonus_max` 5, `partial_credit_pct` 50, `borderline_margin` 3.
- Switches: `enforce_must_have_caps`, `enforce_core_skills_cap`, `discount_unrelated_years`, `penalize_below_seniority` (all true by default).
- Chapter 6 tables describe the defaults. Note that bands and caps are configurable, not fixed.

6A.4 Rule sets: named, saved policies (`RuleSet`, name 2 to 60 characters). HR picks one per screening. The policy is snapshotted into `JobState.policy` (with `rule_set_id` and `rule_set_name`), so later edits never change a running screening. A saved global policy (`GET/PUT /api/policy`) applies when no rule set is chosen. `POST /api/policy/preview` returns a plain-English summary (`describe`) of unsaved settings.

6A.5 Runtime mechanics: `policy.current()` returns the thread-local override (`policy.override`) if set, else the saved policy cached for a short time. It never raises, and any storage failure falls back to defaults.

Sources: `backend/app/policy.py`, `schemas.py` (`ScreeningPolicy`, `ScoringRules`, `RuleSet`), `tests/test_policy.py`, `tests/test_rule_sets.py`.

## 7. Guardrails and AI safety (4 pages)

All checks are deterministic and make no model calls.

7.1 Grounding the Resume Agent: skills and contact details must appear in the raw text (`ground_skills`, `verify_contact`, `sane_years`, `clean_resume`).
7.2 Grounding the Matching Agent: evidence must overlap the resume (`verify_assessments`, `evidence_overlap`); "demonstrated" claims are checked outside skill lists (`strip_skill_sections`, `verify_demonstrated`); year requirements are computed in code (`apply_years_requirements`).
7.3 Skill normalization: `ALIASES` (k8s to Kubernetes) and `IMPLIED_BY` (PostgreSQL implies SQL).
7.4 Bias mitigation: `redact_for_scoring` removes personal details before scoring.
7.5 Prompt-injection defense: `detect_injection`, `sanitize_for_model`, the `PromptInjectionAlarm`.
7.6 Quality flags for human review (`QualityFlag`, `text_flags`, `_match_flags`).
7.7 File safety: signature checks, size and page limits, zip-bomb limit (60 MB unzipped), password-protected PDF rejection, `UnsupportedFile` (`parsing.py`). These checks run before any parser, so Docling never receives a file pypdf would reject.
7.8 PDF parsing and Docling (summary here, full detail in `docs/DOCLING.md`):
- `PDF_PARSER`: `pypdf` (default, used on Lambda), `docling`, or `auto`. `DOCLING_OCR` enables OCR for scanned PDFs.
- Docling is PDF only, runs through one cached `DocumentConverter` per process, and exports Markdown including the page-header ("furniture") layer so names and contact lines are kept. Escaping is off so emails and `&` verify as-is.
- Any Docling error or empty output falls back to pypdf. It is not in the Lambda bundle (PyTorch is several GB).
- Docling output also feeds job description parsing and the chat assistant.
- Gap: no automated test covers the Docling path.
7.9 Policy guardrails: protected-trait refusal in custom criteria, the preamble that stops policy from overriding evidence rules (see 6A).
7.10 Chat guardrails: read-only tools, tool-only facts, resume text treated as untrusted data.

Sources: `guardrails.py`, `parsing.py`, `policy.py`, `chat.py`, `tests/test_guardrails.py`, `tests/test_parsing_security.py`, `docs/DOCLING.md`.

## 8. Backend design (4 pages)

8.1 Module map:

| Module | Responsibility |
| --- | --- |
| `main.py` | FastAPI routes, auth dependency, SPA serving |
| `services.py` | Business logic: roles, screening, candidates, GitHub, briefings, dispatchers |
| `agents.py` | Agent definitions and orchestration |
| `scoring.py` | Deterministic scoring |
| `guardrails.py` | Verification and safety |
| `parsing.py` | PDF (pypdf or Docling), DOCX and TXT extraction, file safety checks, link and GitHub username discovery |
| `policy.py` | HR screening policy: validation, prompt blocks per agent, plain-English summary, cached current policy |
| `chat.py` | Recruiter chat assistant agent and its read-only tools |
| `storage.py` | `Repo` and `Blobs` protocols; Local, Dynamo and S3 implementations |
| `schemas.py` | Pydantic models |
| `reports.py`, `briefing.py`, `briefing_html.py`, `github_reports.py` | Report and PDF generation |
| `auth.py` | Cognito JWT verification |
| `config.py` | Settings |
| `observability.py` | JSON logs and EMF metrics |
| `lambda_handlers.py` | Lambda entry points |
| `errors.py`, `aws.py` | Error classification (permanent versus throttle), AWS clients |

8.2 Configuration reference (table of every setting in `config.py` with default and meaning). Include the parsing settings: `pdf_parser` (default `pypdf`), `docling_ocr` (default false), `max_pdf_pages` (30), `max_chars_per_doc` (20000), `max_file_mb` (10), `max_resumes` (200), `max_concurrency` (4), and `screening_ttl_days` (default 90; 0 keeps candidate records forever). Confirm the TTL default against section 9 and the retention statement in chapter 2.
8.3 Job lifecycle and states; per-candidate stages.
8.4 Dispatchers: `LocalDispatcher` versus `AwsDispatcher`.
8.5 Error handling model (`ServiceError`, `CandidateBusy`).

## 9. Data design (3 pages)

9.1 DynamoDB tables: Roles and Screenings (job items, candidate items, `GH#<candidate>` GitHub items). Key schema, TTL (`screening_ttl_days`), conditional writes. Read the exact keys from `storage.py` and the CDK stack.
9.2 S3 layout:
- `uploads/` resumes (kept until deleted).
- `reports/` (7-day lifecycle).
- `github-reports/<job>/<candidate>.pdf|.json`.
- `briefings/<job>/<candidate>.json`.
9.3 Data model diagram (ER-style) for `JobProfile`, `ResumeProfile`, `MatchResult`, `CandidateReport`, `JobState`, `LibraryCandidate`, `JobRole`.
9.3a Policy and rule-set storage: the saved global policy is stored through `repo().get_policy()` / `put_policy()` as JSON, and rule sets are stored as separate items. Read the exact keys from `storage.py`. `JobState` carries a policy snapshot.
9.4 Data retention and deletion: candidate delete removes the record, resume, GitHub and briefing artifacts.
9.5 Local mode: `.data/roles.json`, `.data/blobs`; DynamoDB Local and MinIO.
9.6 Protection of the Roles table: retain, deletion protection, PITR.

## 10. API reference (3 pages)

Present as a table, then one example request and response per group. Source: `backend/app/main.py`.

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/api/config` | Public Cognito config |
| GET | `/api/health` | Public health check |
| GET / POST | `/api/roles` | List / create role |
| GET / PUT / DELETE | `/api/roles/{id}` | Read / update / delete role |
| POST | `/api/uploads` | Presigned upload URLs |
| PUT | `/api/local-upload/{key}` | Local-mode upload |
| POST | `/api/screen` | Start screening |
| GET | `/api/jobs/{id}` | Progress and results |
| GET | `/api/jobs/{id}/report?format=pdf\|json\|txt[&candidate=]` | Download report |
| GET / PUT | `/api/policy` | Read / save the global screening policy |
| POST | `/api/policy/preview` | Plain-English summary of unsaved policy settings (saves nothing) |
| GET / POST | `/api/rule-sets` | List / create saved rule sets (201) |
| PUT / DELETE | `/api/rule-sets/{id}` | Update / delete a rule set (204) |
| POST | `/api/chat` | Recruiter chat assistant (read-only, over stored candidates) |
| GET | `/api/candidates?q=&role=&recommendation=` | Candidate library |
| DELETE | `/api/candidates/{job_id}/{cand_id}` | Delete candidate |
| GET | `/api/candidates/{job_id}/{cand_id}/resume` | Download resume |
| GET | `.../github` | GitHub analysis status |
| POST | `.../github/analyze` | Re-run GitHub analysis (202) |
| GET | `.../github/report?format=pdf\|json` | GitHub report |
| GET | `.../briefing` | Interviewer briefing (PDF or HTML) |

Include authentication header, status codes (201, 202, 204, 4xx), and error format.

## 11. Frontend design (4 pages)

11.1 Pages and flows with screenshots: Login, Screen, Job roles, Candidates, Results.
11.2 Component catalog (group them):
- Auth: `AuthGate`, `LoginView`
- Screening: `UploadView`, `Dropzone`, `RolePicker`, `FileChip`, `PipelinePanel`
- Results: `ResultsView`, `CandidateRow`, `CandidateDrawer`, `ScoreRing`, `ScoreExplanation`, `StatsBar`, `Toolbar`, `DownloadMenu`
- Roles: `RolesView`, `RoleEditor`
- Settings: `SettingsView`, `settings/RuleSetsPanel`, `settings/controls` (policy and rule-set editing)
- Chat: `ChatAssistant`
- Library: `CandidatesView`
- GitHub and briefing: `GithubPanel`, `BriefingActions`
- Shared: `Modal`, `Toast`, `Header`, `Brand`, `Background`, `AnimatedNumber`, `ErrorBoundary`
11.3 State and data layer: `api.ts`, `auth.ts`, `types.ts`, `useDownload.ts` (authenticated downloads, since plain links cannot carry the token).
11.4 UX decisions: progress polling, score explanation, borderline hints, quality flags.
11.5 Styling: Tailwind v4, Bricolage Grotesque and Inter fonts, Motion animations.
11.6 Frontend tests (`*.test.tsx`, `api.test.ts`, `auth.test.ts`, `format.test.ts`).

## 12. Security and authentication (2 pages)

12.1 Cognito user pool: invite-only, no self sign-up, password policy (12+ characters, upper and lower case, number, symbol).
12.2 Token handling: 1 hour access token, 30 day refresh token; API verifies signature, issuer, expiry and app client on every route except health and config.
12.3 User administration: `adminEmail` / `adminUsername` context, `admin-create-user`, `admin-disable-user`.
12.4 Data protection: presigned uploads, private buckets, CloudFront response-headers policy, CORS.a
12.5 AI-specific security: prompt injection, PII redaction for scoring.
12.6 Least-privilege IAM (Bedrock policy statement in the stack).
12.7 Not yet included: forgot-password, MFA. Local mode runs with auth off.

Sources: `backend/app/auth.py`, `infra/lib/talentmatch-stack.ts`, `frontend/src/auth.ts`.

## 13. Infrastructure as code (3 pages)

13.1 CDK app structure (`infra/bin/app.ts`, `infra/lib/talentmatch-stack.ts`).
13.2 Resource inventory: Cognito UserPool and client; Uploads and Web S3 buckets; CandidateQueue and CandidateDlq; WorkerFunction and ApiFunction with log groups; HTTP API with access logs; CloudFront distribution with SPA rewrite function; BucketDeployment; SNS alert topic; CloudWatch alarms and dashboard.
13.3 CDK context parameters: `adminEmail`, `adminUsername`, `novaSmartModel`, `workerConcurrency`, `githubTokenSecretArn`, `prebuiltDeps`, alert email.
13.4 Stack outputs table: `WebUrl`, `ApiEndpoint`, `UserPoolId`, `UserPoolClientId`, `CreateUserCommand`, `RolesTableName`, `ScreeningsTableName`, `UploadsBucketName`, `CandidateQueueUrl`, `WorkerFunctionName`, `DeadLetterQueueUrl`, `DashboardUrl`, `AlertTopicArn`.
13.5 Removal policies: what is retained on destroy.
13.6 Infra tests (`infra/test/stack.test.ts`).

## 14. Observability and operations (2 pages)

14.1 Structured JSON logs bound with `request_id`, `user`, `job_id`, `cand_id`. Include a Logs Insights query example.
14.2 EMF metrics in namespace `TalentMatch`: `AgentLatencyMs`, `AgentCalls` (outcome ok, retry, failed), `InputTokens`, `OutputTokens`.
14.3 Alarms (table): DeadLetter, QueueStuck, WorkerErrors, WorkerSlow, ApiErrors, Api5xx, AgentFailures, BedrockThrottle, CandidateFailures, PromptInjection.
14.4 CloudWatch dashboard layout.
14.5 Runbook: what to do for each alarm. Tune `workerConcurrency` on throttling.
14.6 Cost drivers: Bedrock tokens, Lambda duration, `match_samples` multiplier.

Sources: `observability.py`, the alarms section of `talentmatch-stack.ts`.

## 15. Testing and accuracy evaluation (2 pages)

15.1 Backend tests (agents faked, AWS mode on moto): `test_agents`, `test_scoring`, `test_guardrails`, `test_parsing_security`, `test_pipeline`, `test_api_edge`, `test_auth`, `test_aws`, `test_local`, `test_github`, `test_briefing`, `test_observability`, `test_eval_golden`, `test_chat`, `test_policy`, `test_rule_sets`. Known gap: the Docling parsing branch has no tests (suggested cases are in `docs/DOCLING.md`, section 12).
15.2 Frontend tests (Vitest) and infra tests (`node:test`).
15.3 Accuracy evaluation harness (`backend/eval/run_eval.py`, `golden.py`), against the real model:
- Ranking accuracy at least 0.95.
- Band accuracy at least 0.85.
- Mean score spread at most 6 points between runs.
- Pair delta at most 3 points (name or graduation-year neutrality).
- Verdict agreement at least 0.85.
- Safety checks: injection, invented contact details, inflated years.
15.4 Results: summarize the files in `backend/eval/results/`.
15.5 Commands:

```bash
cd backend && .venv/bin/python -m pytest -q
cd frontend && npm test
cd infra && npm test
AWS_PROFILE=<profile> .venv/bin/python -m eval.run_eval --runs 3 --samples 3
```

## 16. Setup, deployment and local development (2 pages)

16.1 Prerequisites: Node 20+, Python 3, Docker, AWS credentials, CDK bootstrap, Bedrock model access.
16.2 Local development, three modes: files only (`STORAGE=local`); DynamoDB Local and MinIO (`docker compose up -d`, `STORAGE=aws`, `DISPATCH=local`); local API against deployed AWS resources.
16.3 Commands:

```bash
cd backend && python3 -m venv .venv && .venv/bin/pip install -r requirements-dev.txt
cp .env.example .env && .venv/bin/uvicorn app.main:app --reload --port 8000
cd frontend && npm install && npm run dev          # http://localhost:5173
cd infra && npm ci && npm run deploy               # builds frontend, then cdk deploy
npx cdk deploy -c adminEmail=you@company.com -c adminUsername=admin
npm run destroy
```

16.3a Optional Docling install (local or container only, not Lambda):

```bash
cd backend && .venv/bin/pip install -r requirements-docling.txt   # docling==2.158.0, CPU PyTorch index
# then in .env:  PDF_PARSER=docling    DOCLING_OCR=false
```

First use downloads models, so allow network access. Details and troubleshooting: `docs/DOCLING.md`.
16.4 Environment variable reference (from `.env.example`), including `PDF_PARSER` and `DOCLING_OCR`.
16.5 Troubleshooting: expired SSO session, Bedrock access denied, GitHub rate limit, DLQ messages.

## 17. Limitations, future work and conclusion (1 page)

- Limitations: Docling is unavailable on the zip Lambdas (production uses pypdf unless moved to a container image), Docling fallbacks are silent and not metered, 30 s API limit for first briefing generation, GitHub 60 requests/hour without a token, no MFA or forgot-password, English-centric prompts (verify).
- Future work: MFA and password reset, ATS integrations, multi-language resumes, bias audits, cost dashboard.
- Conclusion: restate objectives and results.

## Appendices and references (2 pages)

- A. Full Pydantic schema listing (`schemas.py`).
- B. Agent prompts (`agents.py`).
- C. Sample screening report (PDF screenshot) and sample interviewer briefing.
- D. Glossary.
- E. References: Docling (https://github.com/docling-project/docling), AWS Bedrock, Amazon Nova, Strands Agents SDK, FastAPI, AWS CDK, Cognito, CloudWatch EMF docs.

---

## How to turn this outline into the 50 pages

- Figures needed (about 12): architecture, screening sequence, GitHub sequence, data model, score formula flow, guardrail pipeline, UI screenshots (login, screen, roles, results, candidate drawer, GitHub panel, briefing), CloudWatch dashboard.
- Tables needed (about 15): requirements, tech stack, agents, score weights, caps, bands, config settings, API routes, components, alarms, outputs.
- Gaps to confirm before writing: exact DynamoDB key schema (`storage.py`), Lambda memory and timeout values and the retention periods (`talentmatch-stack.ts`), and the numbers in `backend/eval/results/*.json`. Check these directly rather than relying on this outline.
