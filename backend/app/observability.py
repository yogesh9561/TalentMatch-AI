"""Structured logs and metrics.

Logs: one JSON object per line, enriched with whatever was bound for the current work item
(request_id, user, job_id, cand_id), so a single id finds every line of a screening in CloudWatch Logs Insights.

Metrics: CloudWatch Embedded Metric Format (EMF). We just print a JSON line; CloudWatch turns it into metrics
(namespace "TalentMatch") for free, with no API calls and no extra permissions. Locally they are plain log lines.
"""
from __future__ import annotations

import contextvars
import json
import logging
import sys
import time
from contextlib import contextmanager
from typing import Any, Iterator, Optional

NAMESPACE = "TalentMatch"

_context: contextvars.ContextVar[dict[str, Any]] = contextvars.ContextVar("log_context", default={})
_metrics_log = logging.getLogger("metrics")
log = logging.getLogger("observability")


# ------------------------------------------------------------------ logging

def bind(**fields: Any) -> contextvars.Token:
    """Adds fields to every log line emitted in this thread/task until reset with `unbind`."""
    return _context.set({**_context.get(), **{k: v for k, v in fields.items() if v is not None}})


def unbind(token: contextvars.Token) -> None:
    _context.reset(token)


def context() -> dict[str, Any]:
    return dict(_context.get())


class JsonFormatter(logging.Formatter):
    def format(self, record: logging.LogRecord) -> str:
        entry: dict[str, Any] = {
            "ts": time.strftime("%Y-%m-%dT%H:%M:%S", time.gmtime(record.created)) + f".{int(record.msecs):03d}Z",
            "level": record.levelname,
            "logger": record.name,
            "msg": record.getMessage(),
            **_context.get(),
        }
        extra = getattr(record, "fields", None)
        if extra:
            entry.update(extra)
        if record.exc_info:
            entry["exc"] = self.formatException(record.exc_info)
        return json.dumps(entry, default=str, ensure_ascii=False)


def setup_logging(level: str = "INFO") -> None:
    """JSON logs on the root logger, in Lambda (which pre-installs a handler) and locally. Safe to call twice."""
    root = logging.getLogger()
    root.setLevel(level.upper())
    if not root.handlers:
        root.addHandler(logging.StreamHandler(sys.stderr))
    for h in root.handlers:
        h.setFormatter(JsonFormatter())
    for noisy in ("botocore", "boto3", "urllib3", "httpx", "httpcore"):
        logging.getLogger(noisy).setLevel(logging.WARNING)
    if not _metrics_log.handlers:  # raw JSON lines, no wrapper, so CloudWatch can parse EMF
        h = logging.StreamHandler(sys.stdout)
        h.setFormatter(logging.Formatter("%(message)s"))
        _metrics_log.addHandler(h)
        _metrics_log.propagate = False
        _metrics_log.setLevel(logging.INFO)


def event(logger: logging.Logger, message: str, level: int = logging.INFO, **fields: Any) -> None:
    """Log a message with extra structured fields."""
    logger.log(level, message, extra={"fields": fields})


# ------------------------------------------------------------------ metrics (EMF)

def emit_metric(name: str, value: float = 1, unit: str = "Count", **dimensions: str) -> None:
    """Publishes one metric. Dimensions are low-cardinality labels (agent name, outcome), never ids."""
    dims = {k: str(v) for k, v in dimensions.items()}
    doc = {
        "_aws": {
            "Timestamp": int(time.time() * 1000),
            "CloudWatchMetrics": [{
                "Namespace": NAMESPACE,
                "Dimensions": [list(dims)] if dims else [[]],
                "Metrics": [{"Name": name, "Unit": unit}],
            }],
        },
        name: value,
        **dims,
    }
    _metrics_log.info(json.dumps(doc))


@contextmanager
def timed(metric: str, **dimensions: str) -> Iterator[None]:
    start = time.perf_counter()
    try:
        yield
    finally:
        emit_metric(metric, round((time.perf_counter() - start) * 1000), "Milliseconds", **dimensions)


def usage_of(result: Any) -> tuple[int, int]:
    """(input_tokens, output_tokens) from a Strands AgentResult, (0, 0) if unavailable."""
    try:
        u = result.metrics.accumulated_usage
        return int(u.get("inputTokens", 0)), int(u.get("outputTokens", 0))
    except Exception:  # noqa: BLE001 - metrics must never break the pipeline
        return 0, 0


def agent_ok(agent: str, started: float, result: Optional[Any] = None) -> None:
    ms = round((time.perf_counter() - started) * 1000)
    emit_metric("AgentLatencyMs", ms, "Milliseconds", Agent=agent)
    emit_metric("AgentCalls", 1, Agent=agent, Outcome="ok")
    tin, tout = usage_of(result) if result is not None else (0, 0)
    if tin or tout:
        emit_metric("InputTokens", tin, Agent=agent)
        emit_metric("OutputTokens", tout, Agent=agent)
    event(log, "agent call ok", agent=agent, latency_ms=ms, input_tokens=tin, output_tokens=tout)


def agent_failed(agent: str, started: float, error: BaseException, attempt: int, will_retry: bool) -> None:
    ms = round((time.perf_counter() - started) * 1000)
    outcome = "retry" if will_retry else "failed"
    emit_metric("AgentCalls", 1, Agent=agent, Outcome=outcome)
    event(log, "agent call failed", level=logging.WARNING, agent=agent, latency_ms=ms, attempt=attempt,
          will_retry=will_retry, error_type=type(error).__name__, error=str(error)[:300])
