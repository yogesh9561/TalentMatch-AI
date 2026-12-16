from typing import Literal

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    aws_region: str = "ap-south-1"
    # Optional named AWS profile (e.g. an SSO profile). Empty = default credential chain (Lambda role).
    aws_profile: str = ""
    # Fast model: extraction (Resume + JD agents). Smart model: matching + report.
    nova_fast_model: str = "global.amazon.nova-2-lite-v1:0"
    nova_smart_model: str = "global.amazon.nova-2-lite-v1:0"

    # "local": in-process workers, files on disk, roles in a JSON file (no AWS resources needed
    #          except Bedrock). "aws": DynamoDB + S3 + SQS + worker Lambda (what the CDK stack deploys).
    storage: Literal["local", "aws"] = "local"
    data_dir: str = ".data"

    # AWS mode resources (set automatically by the CDK stack; copy from stack outputs for local dev)
    roles_table: str = ""
    screenings_table: str = ""
    uploads_bucket: str = ""
    candidate_queue_url: str = ""
    worker_function: str = ""
    # 0 = keep screenings (candidate records) forever
    screening_ttl_days: int = 90
    # Local emulators for storage="aws" (DynamoDB Local + MinIO via docker compose). Empty = real AWS.
    dynamodb_endpoint_url: str = ""
    s3_endpoint_url: str = ""
    s3_access_key: str = "minioadmin"
    s3_secret_key: str = "minioadmin"
    # Who runs resume workers: "auto" = Lambda/SQS if a queue is configured, else in-process threads
    dispatch: Literal["auto", "local", "aws"] = "auto"

    # GitHub Profile Analyzer (optional; never affects match scores).
    # Works unauthenticated (60 core requests/hour per IP). A token or a Secrets Manager secret raises the limit.
    github_enabled: bool = True
    github_token: str = ""
    github_token_secret_arn: str = ""
    github_api_url: str = "https://api.github.com"
    github_timeout_s: float = 10
    # Total wall-clock budget for collecting one profile's data
    github_budget_s: float = 60
    # Repositories whose /languages byte counts are fetched (each costs one API request)
    github_language_repos: int = 8

    # Amazon Cognito sign-in. Both set = every /api route (except health/config) requires a valid access token.
    # Both empty = auth is off (local development only). The CDK stack always sets them.
    cognito_user_pool_id: str = ""
    cognito_client_id: str = ""

    # --- AI accuracy ---
    # Matching Agent judgements per resume. >1 takes the median verdict per requirement, which removes
    # one-off model slips. Costs one extra model call per sample.
    match_samples: int = 1
    # Attempts per agent call when the model returns unusable output (throttling is retried separately).
    agent_attempts: int = 3
    # Seconds a single model call may take before it is abandoned and retried.
    model_timeout_s: int = 90
    # Documents longer than this many PDF pages are rejected (guards cost and time).
    max_pdf_pages: int = 30
    # PDF text extraction. "pypdf" = fast, light (what Lambda uses). "docling" = layout-aware (columns, tables,
    # reading order, optional OCR); needs `pip install docling`, too large for the zip Lambdas. "auto" = Docling
    # when installed, else pypdf. Any Docling failure falls back to pypdf.
    pdf_parser: Literal["auto", "pypdf", "docling"] = "pypdf"
    # OCR scanned PDFs in Docling (downloads extra models on first use).
    docling_ocr: bool = False
    log_level: str = "INFO"

    max_concurrency: int = 4
    max_resumes: int = 200
    max_file_mb: int = 10
    max_chars_per_doc: int = 20000
    cors_origins: str = "http://localhost:5173"


settings = Settings()
