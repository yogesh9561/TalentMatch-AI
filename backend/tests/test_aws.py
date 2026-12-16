"""AWS mode against moto: DynamoDB + S3 + SQS, worker Lambda handler, idempotent redelivery."""
import json

import boto3
import pytest
from fastapi.testclient import TestClient
from moto import mock_aws

from app import lambda_handlers, services
from app.config import settings
from app.main import app
from tests.conftest import reset_caches

REGION = "ap-south-1"
JD = "Senior Backend Engineer. 5+ years Python and AWS required. Docker nice to have."


@pytest.fixture
def aws_mode(monkeypatch, jd_calls):
    monkeypatch.setenv("AWS_ACCESS_KEY_ID", "testing")
    monkeypatch.setenv("AWS_SECRET_ACCESS_KEY", "testing")
    monkeypatch.delenv("AWS_PROFILE", raising=False)
    with mock_aws():
        ddb = boto3.client("dynamodb", region_name=REGION)
        ddb.create_table(TableName="roles", BillingMode="PAY_PER_REQUEST",
                         AttributeDefinitions=[{"AttributeName": "id", "AttributeType": "S"}],
                         KeySchema=[{"AttributeName": "id", "KeyType": "HASH"}])
        ddb.create_table(TableName="screenings", BillingMode="PAY_PER_REQUEST",
                         AttributeDefinitions=[{"AttributeName": "pk", "AttributeType": "S"},
                                               {"AttributeName": "sk", "AttributeType": "S"}],
                         KeySchema=[{"AttributeName": "pk", "KeyType": "HASH"},
                                    {"AttributeName": "sk", "KeyType": "RANGE"}])
        s3 = boto3.client("s3", region_name=REGION)
        s3.create_bucket(Bucket="uploads", CreateBucketConfiguration={"LocationConstraint": REGION})
        queue_url = boto3.client("sqs", region_name=REGION).create_queue(QueueName="cands")["QueueUrl"]

        for k, v in {"storage": "aws", "aws_profile": "", "aws_region": REGION, "roles_table": "roles",
                     "screenings_table": "screenings", "uploads_bucket": "uploads",
                     "candidate_queue_url": queue_url, "worker_function": "worker", "dynamodb_endpoint_url": "",
                     "s3_endpoint_url": "", "dispatch": "auto", "screening_ttl_days": 90}.items():
            monkeypatch.setattr(settings, k, v)
        reset_caches()

        # Lambda async invoke -> call the worker handler directly
        started = []
        monkeypatch.setattr(services.AwsDispatcher, "start", lambda self, job_id: started.append(job_id))
        yield {"s3": s3, "queue_url": queue_url, "started": started, "jd_calls": jd_calls}
        reset_caches()


def put_files(c, s3, files):
    tickets = c.post("/api/uploads", json={"files": [{"name": n, "size": len(b)} for n, b in files.items()]}).json()
    for t in tickets:
        assert t["url"].startswith(f"https://uploads.s3.{REGION}.amazonaws.com/uploads/")
        assert t["headers"]["Content-Type"]
        s3.put_object(Bucket="uploads", Key=t["key"], Body=files[t["name"]])  # what the browser PUT does
    return [{"key": t["key"], "filename": t["name"]} for t in tickets]


def drain(queue_url, redeliver_first=False):
    sqs = boto3.client("sqs", region_name=REGION)
    records = []
    while True:
        msgs = sqs.receive_message(QueueUrl=queue_url, MaxNumberOfMessages=10,
                                   AttributeNames=["ApproximateReceiveCount"]).get("Messages", [])
        if not msgs:
            break
        for m in msgs:
            records.append({"messageId": m["MessageId"], "body": m["Body"], "attributes": m["Attributes"]})
            sqs.delete_message(QueueUrl=queue_url, ReceiptHandle=m["ReceiptHandle"])
    if redeliver_first and records:
        records.insert(0, dict(records[0]))  # duplicate delivery
    res = lambda_handlers.worker_handler({"Records": records}, None)
    return records, res


def test_full_flow_on_dynamodb_s3_sqs(aws_mode):
    s3, q = aws_mode["s3"], aws_mode["queue_url"]
    c = TestClient(app)

    role = c.post("/api/roles", json={"title": "Backend Engineer", "jd_text": JD}).json()
    assert c.get("/api/roles").json()[0]["id"] == role["id"]

    refs = put_files(c, s3, {"Senior Jane.txt": b"Senior Jane, Python", "Junior Sam.txt": b"Junior Sam, Python",
                             "blank.txt": b"  "})
    job = c.post("/api/screen", json={"role_id": role["id"], "resumes": refs}).json()
    assert aws_mode["started"] == [job["id"]]
    assert c.get(f"/api/jobs/{job['id']}").json()["status"] == "processing"

    lambda_handlers.worker_handler({"action": "start", "job_id": job["id"]}, None)
    records, res = drain(q, redeliver_first=True)
    assert len(records) == 4 and res == {"batchItemFailures": []}

    done = c.get(f"/api/jobs/{job['id']}").json()
    assert done["status"] == "done"
    assert done["completed"] == 3  # duplicate delivery was not double counted
    assert [x["index"] for x in done["candidates"]] == [0, 1, 2]
    assert sorted(x["status"] for x in done["candidates"]) == ["done", "done", "error"]
    assert len(aws_mode["jd_calls"]) == 1  # only the role creation

    rep = c.get(f"/api/jobs/{job['id']}/report?format=pdf", follow_redirects=False)
    assert rep.status_code == 302 and "reports/" in rep.headers["location"]
    assert s3.get_object(Bucket="uploads", Key=f"reports/{job['id']}/screening-report.pdf")["Body"].read()[:4] == b"%PDF"


def test_uploaded_jd_runs_jd_agent_in_worker(aws_mode):
    s3, q = aws_mode["s3"], aws_mode["queue_url"]
    c = TestClient(app)
    jd_ref = put_files(c, s3, {"jd.txt": JD.encode()})[0]
    refs = put_files(c, s3, {"Senior A.txt": b"Senior A, Python"})
    job = c.post("/api/screen", json={"jd_key": jd_ref["key"], "resumes": refs}).json()
    assert job["job_profile"] is None

    lambda_handlers.worker_handler({"action": "start", "job_id": job["id"]}, None)
    assert c.get(f"/api/jobs/{job['id']}").json()["job_profile"]["role_title"] == "Backend Engineer"
    drain(q)
    assert c.get(f"/api/jobs/{job['id']}").json()["status"] == "done"


def test_throttle_retries_then_gives_up(aws_mode, monkeypatch):
    s3, q = aws_mode["s3"], aws_mode["queue_url"]
    c = TestClient(app)
    refs = put_files(c, s3, {"Senior A.txt": b"Senior A, Python"})
    job = c.post("/api/screen", json={"jd_text": JD, "resumes": refs}).json()
    lambda_handlers.worker_handler({"action": "start", "job_id": job["id"]}, None)

    class ThrottlingException(Exception):
        pass

    def throttled(_text):
        raise ThrottlingException("ThrottlingException: rate exceeded")

    monkeypatch.setattr(services, "run_resume_agent", throttled)
    body = json.dumps({"job_id": job["id"], "cand_id": job["candidates"][0]["id"]})
    first = lambda_handlers.worker_handler(
        {"Records": [{"messageId": "m1", "body": body, "attributes": {"ApproximateReceiveCount": "1"}}]}, None)
    assert first == {"batchItemFailures": [{"itemIdentifier": "m1"}]}  # goes back to SQS
    assert c.get(f"/api/jobs/{job['id']}").json()["status"] == "processing"

    last = lambda_handlers.worker_handler(
        {"Records": [{"messageId": "m1", "body": body, "attributes": {"ApproximateReceiveCount": "3"}}]}, None)
    assert last == {"batchItemFailures": []}
    j = c.get(f"/api/jobs/{job['id']}").json()
    assert j["status"] == "done" and "busy" in j["candidates"][0]["error"]


def test_jd_failure_marks_job_error(aws_mode, monkeypatch):
    c = TestClient(app)
    refs = put_files(c, aws_mode["s3"], {"a.txt": b"A, Python"})
    job = c.post("/api/screen", json={"jd_text": JD, "resumes": refs}).json()

    def boom(_):
        raise RuntimeError("AccessDeniedException: no model access")

    monkeypatch.setattr(services, "run_jd_agent", boom)
    lambda_handlers.worker_handler({"action": "start", "job_id": job["id"]}, None)
    j = c.get(f"/api/jobs/{job['id']}").json()
    assert j["status"] == "error" and "denied access" in j["error"]


def test_api_handler_http_api_v2_event(aws_mode):
    event = {
        "version": "2.0", "routeKey": "$default", "rawPath": "/api/roles", "rawQueryString": "",
        "headers": {"host": "example.cloudfront.net", "content-type": "application/json"},
        "requestContext": {"http": {"method": "POST", "path": "/api/roles", "sourceIp": "1.2.3.4",
                                    "protocol": "HTTP/1.1", "userAgent": "test"},
                           "stage": "$default", "requestId": "r1", "accountId": "123", "apiId": "a",
                           "domainName": "example.cloudfront.net", "timeEpoch": 0},
        "body": json.dumps({"title": "QA Engineer", "jd_text": JD}), "isBase64Encoded": False,
    }

    class Ctx:
        aws_request_id = "r1"

    res = lambda_handlers.api_handler(event, Ctx())
    assert res["statusCode"] == 201, res
    assert json.loads(res["body"])["title"] == "QA Engineer"
def test_candidate_library_search_and_delete(aws_mode):
    c = TestClient(app)
    role = c.post("/api/roles", json={"title": "Backend Engineer", "jd_text": JD}).json()
    refs = put_files(c, aws_mode["s3"], {"Senior Jane.txt": b"Senior Jane, 8 yrs", "Junior Sam.txt": b"Junior Sam, 1 yr"})
    job = c.post("/api/screen", json={"role_id": role["id"], "resumes": refs}).json()
    # still pending: listed, but can't be deleted
    pending = c.get("/api/candidates").json()
    assert len(pending) == 2
    assert c.delete(f"/api/candidates/{job['id']}/{pending[0]['candidate']['id']}").status_code == 409
    aws_mode["started"].clear()
    services.run_start(job["id"])
    drain(aws_mode["queue_url"])
    rows = c.get("/api/candidates").json()
    assert {r["candidate"]["status"] for r in rows} == {"done"} and rows[0]["role_title"] == "Backend Engineer"
    assert [r["candidate"]["resume"]["candidate_name"] for r in c.get("/api/candidates", params={"q": "jane"}).json()] == ["Senior Jane"]
    assert len(c.get("/api/candidates", params={"q": "backend python"}).json()) == 2
    assert len(c.get("/api/candidates", params={"role": "Nope"}).json()) == 0
    assert len(c.get("/api/candidates", params={"recommendation": "Reject"}).json()) == 1
    jane = next(r for r in rows if "Jane" in r["candidate"]["filename"])["candidate"]
    assert c.get(f"/api/candidates/{job['id']}/{jane['id']}/resume", follow_redirects=False).status_code == 302
    assert c.delete(f"/api/candidates/{job['id']}/{jane['id']}").status_code == 204
    keys = [o["Key"] for o in aws_mode["s3"].list_objects_v2(Bucket="uploads", Prefix="uploads/").get("Contents", [])]
    assert jane["file_key"] not in keys and len(keys) == 1  # resume file removed from S3
    j = c.get(f"/api/jobs/{job['id']}").json()
    assert (j["total"], j["completed"], j["status"]) == (1, 1, "done")
    assert c.delete(f"/api/candidates/{job['id']}/{jane['id']}").status_code == 404
    sam = c.get("/api/candidates").json()[0]["candidate"]
    assert c.delete(f"/api/candidates/{job['id']}/{sam['id']}").status_code == 204
    assert c.get(f"/api/jobs/{job['id']}").status_code == 404  # empty screening removed
    assert c.get("/api/candidates").json() == []


def test_rule_sets_and_snapshot_on_dynamodb(aws_mode):
    c = TestClient(app)
    rs = c.post("/api/rule-sets", json={"name": "Strict", "policy": {"strictness": "strict"}}).json()
    assert [r["name"] for r in c.get("/api/rule-sets").json()] == ["Strict"]
    assert c.get("/api/candidates").json() == []  # the CONFIG items never show up in the candidate library
    refs = put_files(c, aws_mode["s3"], {"Senior A.txt": b"Senior A, Python"})
    job = c.post("/api/screen", json={"jd_text": JD, "resumes": refs, "rule_set_id": rs["id"]}).json()
    assert services.repo().get_job_policy(job["id"]).strictness == "strict"
    got = c.get(f"/api/jobs/{job['id']}").json()
    assert got["rule_set_name"] == "Strict" and got["policy"]["strictness"] == "strict"
    assert c.delete(f"/api/rule-sets/{rs['id']}").status_code == 204
    assert c.get("/api/rule-sets").json() == []
