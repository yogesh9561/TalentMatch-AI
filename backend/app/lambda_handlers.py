"""AWS Lambda entry points.

api_handler     HTTP API -> FastAPI (via Mangum)
worker_handler  {"action": "start", "job_id"}  async invoke from the API
                {"action": "github", "job_id", "cand_id"}  on-demand GitHub re-analysis
                SQS batch of {"job_id", "cand_id"} messages, one per resume
"""
import json
import logging

from mangum import Mangum

from . import observability, services
from .main import app

log = logging.getLogger("worker")

MAX_RECEIVES = 3  # keep in sync with the queue's DLQ maxReceiveCount

api_handler = Mangum(app, lifespan="off")


def worker_handler(event, context):
    token = observability.bind(request_id=getattr(context, "aws_request_id", None))
    try:
        return _worker(event)
    finally:
        observability.unbind(token)


def _worker(event):
    if event.get("action") == "start":
        services.run_start(event["job_id"])
        return {"ok": True}
    if event.get("action") == "github":
        services.run_github_analysis(event["job_id"], event["cand_id"])
        return {"ok": True}

    failures = []
    for record in event.get("Records", []):
        try:
            body = json.loads(record["body"])
            receives = int(record.get("attributes", {}).get("ApproximateReceiveCount", "1"))
            services.run_candidate(body["job_id"], body["cand_id"], final_attempt=receives >= MAX_RECEIVES)
        except Exception:  # noqa: BLE001
            log.exception("Candidate task failed; will retry")
            failures.append({"itemIdentifier": record["messageId"]})
    # Partial batch response: only failed messages return to the queue.
    return {"batchItemFailures": failures}
