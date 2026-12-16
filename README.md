# TalentMatch AI

AI resume screening with four Strands agents (JD, Resume, Matching, Report) on Amazon Bedrock Nova.

- **Backend**: FastAPI + Strands Agents SDK (`backend/`)
- **Frontend**: React 19, Tailwind CSS v4, Motion (`frontend/`)
- **Infrastructure**: AWS CDK (TypeScript): DynamoDB, S3, SQS, Lambda, API Gateway (`infra/`)

## Job description options

HR can provide the job description three ways on the Screen page:

| Option | What happens |
| --- | --- |
| **Saved role** (dropdown) | Pick a role from the Job roles library. It was analyzed by the JD Agent when saved, so the screening skips that step. |
| **Paste** | Paste JD text. Optional "Save as a job role for next time". |
| **Upload** | Upload a PDF / DOCX / TXT JD. Same optional save. |

The **Job roles** page lets HR create, edit (re-analyzes only when the description changes), delete and
search roles, and start a screening for a role in one click.

## Architecture (AWS)

```
Browser ──► HTTP API ─► ApiFunction (FastAPI/Mangum)
                                         │  roles CRUD, presigned uploads, job status, reports
                                         ├─► DynamoDB  Roles, Screenings + candidate library (kept until deleted)
                                         ├─► S3        uploads/ (resumes, kept until deleted), reports/ (7 days)
                                         └─► WorkerFunction (async) ─ JD Agent if needed
                                                   └─► SQS (1 msg per resume) ─► WorkerFunction
                                                          Resume → Matching → Report agents
Browser ──PUT (presigned)──► S3 uploads   (files never pass through Lambda)
```

- Up to 200 resumes per screening; `workerConcurrency` (default 5) resumes run in parallel.
- Redelivered SQS messages are counted once (conditional DynamoDB writes). Bedrock throttling is
  retried up to 3 times, then the resume is marked failed instead of blocking the job; a DLQ catches the rest.
- Roles table keeps data if the stack is deleted (retain + deletion protection + point-in-time recovery).

## Deploy to AWS

Prerequisites: Node 20+, Docker (bundles the Python Lambda code), AWS credentials, CDK bootstrapped
in the target account/region, Bedrock access to the Nova model.

```bash
aws sso login --profile ram-cloudnaut
cd infra
npm ci
AWS_PROFILE=ram-cloudnaut npm run deploy     # builds the frontend, then cdk deploy
```

The `ApiEndpoint` output is the API URL. Other outputs (table names, bucket, queue, worker) can be copied into
`backend/.env` with `STORAGE=aws` to run the API locally against the cloud resources.

Change models or parallelism with CDK context, e.g.
`npx cdk deploy -c novaSmartModel=apac.amazon.nova-pro-v1:0 -c workerConcurrency=10`.

Remove: `npm run destroy` (the Roles table is retained; delete it manually if you really want to).

## Sign-in (Amazon Cognito)

The app opens on a username + password login page. Access is invite-only: there is no self sign-up, so only
users an administrator creates can get in.

- **How it works:** the stack creates a Cognito user pool and a browser app client. The browser signs in
  with the pool (1 hour access token, silently renewed with a 30 day refresh token). The API verifies the
  token's signature, issuer, expiry and app client on **every** `/api` route. Only `/api/health` and
  `/api/config` are public.
- **Downloads** (reports, resumes) are fetched with the token and saved by the browser, because plain links
  can't carry it.
- **Password policy:** 12+ characters with upper and lower case, a number and a symbol.

Create the first user in either of two ways:

```bash
# A) at deploy time: Cognito emails a temporary password to this address
npx cdk deploy -c adminEmail=you@company.com -c adminUsername=admin

# B) any time afterwards (the command is also printed as the CreateUserCommand stack output)
aws cognito-idp admin-create-user --user-pool-id <UserPoolId> --username jane \
  --temporary-password '<Temp#Pass12345>' --message-action SUPPRESS
```

New users are asked to choose their own password on first sign-in. To remove access, disable or delete the
user in the Cognito console (`aws cognito-idp admin-disable-user`). Their session ends at the next token renewal,
at most an hour later.

Local development runs **without** login by default. To try the login page locally, set `COGNITO_USER_POOL_ID`
and `COGNITO_CLIENT_ID` in `backend/.env` from the stack outputs (`UserPoolId`, `UserPoolClientId`).

Not included yet: self-service "forgot password" and MFA. Both are supported by Cognito and can be added later.
The user pool is retained (deletion protection on) if the stack is destroyed.

## Candidate library

The **Candidates** page lists every screened candidate with scores, extracted details, recommendation and the
original resume (download). Search matches name, job role, email, phone, skills, companies, education and more;
you can also filter by job role / recommendation. Deleting a candidate removes their DynamoDB record and the
resume file in S3 (candidates still being screened can't be deleted).

## GitHub Profile Analyzer (optional)

If a resume contains a GitHub profile link (visible text, or a hyperlink hidden behind link text in PDF/DOCX),
a fifth agent, the **GitHub Analysis Agent**, runs after the candidate's screening result is saved. It calls the
`github_profile_analyzer` Strands tool, which reads the public GitHub API (repositories, language byte
distribution, commits, pull requests, issues, last ~90 days of activity). Nova then writes technical strengths,
project insights, a contribution summary and areas requiring review. The results appear in the candidate drawer
under **GitHub analysis**, with separate PDF and JSON downloads.

- **Scores aren't affected.** GitHub data never reaches the Matching or Report agents. A missing profile just
  skips the step. GitHub failures (rate limit, not found, timeout) are recorded on the GitHub panel, which offers
  **Run analysis** to retry. The candidate's screening status isn't changed.
- **Storage:** reports live in the uploads bucket under `github-reports/<job>/<candidate>.pdf|.json`. Metadata
  lives in the screenings table as `GH#<candidate>` items. Both are removed when the candidate is deleted.
- **Rate limits:** works without a token (60 GitHub requests/hour, roughly 5 profiles/hour). For volume, put a
  read-only GitHub token in a Secrets Manager secret and deploy with
  `npx cdk deploy -c githubTokenSecretArn=arn:aws:secretsmanager:...`, or set `GITHUB_TOKEN` locally.
  `GITHUB_ENABLED=false` turns the feature off.

## Interviewer Briefing Report

In the candidate drawer, **Interview** offers **Download PDF** and **Print** for a 1-3 page briefing: candidate
overview, JD match score, summary, skills, strengths and gaps, five tailored questions (expected answer points,
evaluation criteria, follow-ups) and a feedback form. A sixth agent, the **Briefing Agent** (Nova), writes the
questions from the stored screening analysis the first time the report is requested. They are saved in the uploads
bucket under `briefings/<job>/<candidate>.json` and removed with the candidate. The API Lambda generates them, so
the first request must finish within API Gateway's 30 s limit. No new AWS resources or settings are needed.

## Local development

Bedrock is the only real AWS service needed. Two storage modes:

**DynamoDB + S3 locally (default in `.env`)**: `docker compose up -d` starts DynamoDB Local (`:8001`) and MinIO,
an S3-compatible server (`:9100`, console `:9101`, login `minioadmin`/`minioadmin`). Tables and the bucket are created
on first start; data persists in docker volumes. Set `STORAGE=aws` and the variables shown in `backend/.env.example`.
Leave `DYNAMODB_ENDPOINT_URL` / `S3_ENDPOINT_URL` empty to use real AWS resources instead.

**Files only**: `STORAGE=local` keeps roles in `backend/.data/roles.json`,
files in `backend/.data/blobs`, and runs agents in threads. Screenings are lost on restart, so the library is empty.

```bash
# backend
cd backend
python3 -m venv .venv && .venv/bin/pip install -r requirements-dev.txt
cp .env.example .env
.venv/bin/uvicorn app.main:app --reload --port 8000

# frontend (new terminal) -> http://localhost:5173
cd frontend && npm install && npm run dev
```

Tests (agents are faked; AWS mode runs against moto):

```bash
cd backend && .venv/bin/python -m pytest -q
```

## API

All routes except `/api/health` and `/api/config` need `Authorization: Bearer <Cognito access token>` when
sign-in is enabled.

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/api/config` | Public: Cognito region and app client id (`auth: null` when sign-in is off) |
| GET | `/api/roles` | List saved job roles |
| POST | `/api/roles` | Create role `{title, department, jd_text \| jd_key}` (runs JD Agent) |
| PUT / DELETE | `/api/roles/{id}` | Update / delete role |
| POST | `/api/uploads` | Get presigned upload URLs `{files:[{name,size}]}` |
| POST | `/api/screen` | Start `{role_id \| jd_text \| jd_key, resumes:[{key, filename}]}` |
| GET | `/api/jobs/{id}` | Progress and results |
| GET | `/api/candidates?q=&role=&recommendation=` | Candidate library with search / filters |
| GET / DELETE | `/api/candidates/{job_id}/{cand_id}[/resume]` | Download resume / delete candidate + resume |
| GET | `/api/jobs/{id}/report?format=pdf\|json\|txt[&candidate=]` | Download report |
| GET | `/api/candidates/{job_id}/{cand_id}/github` | GitHub analysis status + report (`skipped` if no profile) |
| POST | `/api/candidates/{job_id}/{cand_id}/github/analyze` | Re-run GitHub analysis (e.g. after a rate limit) |
| GET | `/api/candidates/{job_id}/{cand_id}/github/report?format=pdf\|json` | Download the GitHub Analysis Report |
