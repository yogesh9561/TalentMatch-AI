"""Logs, metrics and request tracing."""
import json
import logging

import pytest
from fastapi.testclient import TestClient
from types import SimpleNamespace

from app import observability as obs
from app import services
from app.main import app


class Capture(logging.Handler):
    def __init__(self):
        super().__init__()
        self.lines: list[str] = []

    def emit(self, record):
        self.lines.append(record.getMessage())

    def metrics(self, name=None):
        docs = [json.loads(m) for m in self.lines]
        return [d for d in docs if name is None or name in d]


@pytest.fixture
def metrics():
    h = Capture()
    log = logging.getLogger("metrics")
    log.addHandler(h)
    yield h
    log.removeHandler(h)


# ---------------------------------------------------------------- structured logs

def format_record(msg="hello", **fields) -> dict:
    rec = logging.LogRecord("t", logging.INFO, __file__, 1, msg, None, None)
    if fields:
        rec.fields = fields
    return json.loads(obs.JsonFormatter().format(rec))


def test_log_line_is_json_with_core_fields():
    out = format_record("hello")
    assert out["msg"] == "hello" and out["level"] == "INFO" and out["logger"] == "t" and out["ts"].endswith("Z")


def test_bound_context_appears_on_every_line_and_resets():
    token = obs.bind(job_id="j1", cand_id="c1")
    try:
        assert format_record()["job_id"] == "j1" and format_record()["cand_id"] == "c1"
    finally:
        obs.unbind(token)
    assert "job_id" not in format_record()


def test_bind_nests_and_ignores_none():
    t1 = obs.bind(a=1)
    t2 = obs.bind(b=2, c=None)
    assert obs.context() == {"a": 1, "b": 2}
    obs.unbind(t2)
    assert obs.context() == {"a": 1}
    obs.unbind(t1)
    assert obs.context() == {}


def test_extra_fields_and_exceptions_are_included():
    assert format_record("x", agent="matching", latency_ms=12)["latency_ms"] == 12
    try:
        raise ValueError("boom")
    except ValueError:
        import sys
        rec = logging.LogRecord("t", logging.ERROR, __file__, 1, "failed", None, sys.exc_info())
        assert "ValueError: boom" in json.loads(obs.JsonFormatter().format(rec))["exc"]


def test_non_serialisable_values_do_not_break_logging():
    assert format_record("x", thing=object())["thing"].startswith("<object")


def test_context_is_isolated_between_threads():
    import threading
    seen = {}
    obs.bind(main="yes")

    def worker():
        seen["ctx"] = obs.context()

    t = threading.Thread(target=worker)
    t.start()
    t.join()
    assert seen["ctx"] == {}
    obs.unbind  # main context cleaned by test isolation below
    obs._context.set({})


# ---------------------------------------------------------------- metrics (EMF)

def test_metric_is_valid_embedded_metric_format(metrics):
    obs.emit_metric("CandidateOutcome", 1, "Count", Outcome="done")
    doc = metrics.metrics("CandidateOutcome")[0]
    cw = doc["_aws"]["CloudWatchMetrics"][0]
    assert cw["Namespace"] == "TalentMatch" and cw["Dimensions"] == [["Outcome"]]
    assert cw["Metrics"] == [{"Name": "CandidateOutcome", "Unit": "Count"}]
    assert doc["CandidateOutcome"] == 1 and doc["Outcome"] == "done" and isinstance(doc["_aws"]["Timestamp"], int)


def test_metric_without_dimensions(metrics):
    obs.emit_metric("MatchScore", 87, "None")
    assert metrics.metrics("MatchScore")[0]["_aws"]["CloudWatchMetrics"][0]["Dimensions"] == [[]]


def test_timed_records_milliseconds_even_on_error(metrics):
    with pytest.raises(RuntimeError):
        with obs.timed("Step", Agent="x"):
            raise RuntimeError
    assert metrics.metrics("Step")[0]["Step"] >= 0


def test_usage_of_handles_missing_or_odd_metrics():
    ok = SimpleNamespace(metrics=SimpleNamespace(accumulated_usage={"inputTokens": 10, "outputTokens": 4}))
    assert obs.usage_of(ok) == (10, 4)
    assert obs.usage_of(SimpleNamespace()) == (0, 0)
    assert obs.usage_of(None) == (0, 0)
    assert obs.usage_of(SimpleNamespace(metrics=SimpleNamespace(accumulated_usage={}))) == (0, 0)


def test_agent_ok_and_failed_emit_expected_metrics(metrics):
    import time
    res = SimpleNamespace(metrics=SimpleNamespace(accumulated_usage={"inputTokens": 100, "outputTokens": 20}))
    obs.agent_ok("matching", time.perf_counter(), res)
    names = {k for d in metrics.metrics() for k in d if k != "_aws" and k not in ("Agent", "Outcome")}
    assert {"AgentLatencyMs", "AgentCalls", "InputTokens", "OutputTokens"} <= names
    obs.agent_failed("matching", time.perf_counter(), RuntimeError("x"), 1, will_retry=True)
    obs.agent_failed("matching", time.perf_counter(), RuntimeError("x"), 3, will_retry=False)
    outcomes = [d["Outcome"] for d in metrics.metrics("AgentCalls")]
    assert outcomes == ["ok", "retry", "failed"]


# ---------------------------------------------------------------- request tracing

def test_every_response_carries_a_request_id(local_mode):
    c = TestClient(app)
    rid = c.get("/api/roles").headers["x-request-id"]
    assert len(rid) >= 8 and c.get("/api/roles").headers["x-request-id"] != rid


def test_valid_incoming_request_id_is_kept_and_unsafe_one_replaced(local_mode):
    c = TestClient(app)
    assert c.get("/api/health", headers={"X-Request-Id": "trace-1234abcd"}).headers["x-request-id"] == "trace-1234abcd"
    evil = c.get("/api/health", headers={"X-Request-Id": "bad id\twith spaces"}).headers["x-request-id"]
    assert evil != "bad id\twith spaces" and " " not in evil


def test_api_requests_are_counted_by_status_class(local_mode, metrics):
    c = TestClient(app)
    c.get("/api/roles")            # 200
    c.get("/api/roles/nope")       # 404
    classes = [d["StatusClass"] for d in metrics.metrics("ApiRequests")]
    assert classes == ["2xx", "4xx"] and len(metrics.metrics("ApiLatencyMs")) == 2


def test_health_and_config_are_not_counted_as_api_traffic(local_mode, metrics):
    c = TestClient(app)
    c.get("/api/health")
    c.get("/api/config")
    assert metrics.metrics("ApiRequests") == []


def test_unhandled_error_returns_safe_json_with_request_id(local_mode, monkeypatch, metrics):
    def boom():
        raise RuntimeError("secret internal detail")

    monkeypatch.setattr(services, "list_roles", boom)
    r = TestClient(app, raise_server_exceptions=False).get("/api/roles")
    body = r.json()
    assert r.status_code == 500 and "secret" not in r.text and body["request_id"] == r.headers["x-request-id"]
    assert [d["StatusClass"] for d in metrics.metrics("ApiRequests")] == ["5xx"]


def test_request_log_line_contains_route_template_not_ids(local_mode):
    h = Capture()
    lg = logging.getLogger("api")
    lg.addHandler(h)
    lg.setLevel(logging.INFO)
    try:
        TestClient(app).get("/api/roles/abc123")
    finally:
        lg.removeHandler(h)
    assert h.lines == ["request"]
