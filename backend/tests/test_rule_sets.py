"""Saved rule sets: HR names a set of AI rules once, then picks it when starting a screening."""
import pytest
from fastapi.testclient import TestClient

from app import agents, policy, services
from app.main import app
from app.schemas import ScreeningPolicy
from tests.test_local import JD, upload, wait_done

STRICT = {"name": "Senior hire", "policy": {"strictness": "strict", "custom_criteria": ["Has led a team"]}}


def test_crud_and_unique_names(local_mode):
    c = TestClient(app)
    assert c.get("/api/rule-sets").json() == []
    made = c.post("/api/rule-sets", json=STRICT)
    assert made.status_code == 201 and "strictly" in made.json()["summary"][0]
    rid = made.json()["id"]
    assert c.post("/api/rule-sets", json={**STRICT, "name": "  senior HIRE "}).status_code == 409
    upd = c.put(f"/api/rule-sets/{rid}", json={"name": "Senior hire", "policy": {"strictness": "lenient"}})
    assert upd.status_code == 200 and upd.json()["policy"]["strictness"] == "lenient"
    assert [r["name"] for r in c.get("/api/rule-sets").json()] == ["Senior hire"]
    assert c.delete(f"/api/rule-sets/{rid}").status_code == 204
    assert c.delete(f"/api/rule-sets/{rid}").status_code == 404
    assert c.put(f"/api/rule-sets/{rid}", json=STRICT).status_code == 404


def test_rule_sets_survive_a_restart(local_mode):
    c = TestClient(app)
    c.post("/api/rule-sets", json=STRICT)
    services.repo.cache_clear()
    assert [r["name"] for r in c.get("/api/rule-sets").json()] == ["Senior hire"]


def test_protected_traits_and_bad_cutoffs_are_refused(local_mode):
    c = TestClient(app)
    assert c.post("/api/rule-sets", json={"name": "Bad", "policy": {"custom_criteria": ["female only"]}}).status_code == 422
    bad = {"scoring": {"strong_min": 60, "shortlist_min": 65}}
    assert c.post("/api/rule-sets", json={"name": "Bad", "policy": bad}).status_code == 422
    assert c.post("/api/rule-sets", json={"name": " ", "policy": {}}).status_code == 422


def test_screening_snapshots_the_chosen_rule_set(local_mode):
    c = TestClient(app)
    rid = c.post("/api/rule-sets", json=STRICT).json()["id"]
    refs = upload(c, {"Senior A.txt": b"Senior A, Python"})
    job = c.post("/api/screen", json={"jd_text": JD, "resumes": refs, "rule_set_id": rid}).json()
    assert job["rule_set_id"] == rid and job["rule_set_name"] == "Senior hire"
    assert job["policy"]["strictness"] == "strict"
    # editing or deleting the rule set later must not change a screening that already started
    c.put(f"/api/rule-sets/{rid}", json={"name": "Senior hire", "policy": {"strictness": "lenient"}})
    c.delete(f"/api/rule-sets/{rid}")
    done = wait_done(c, job["id"])
    assert done["status"] == "done" and done["policy"]["strictness"] == "strict"
    assert services.repo().get_job_policy(job["id"]).strictness == "strict"


def test_screening_without_a_rule_set_uses_the_default_rules(local_mode):
    c = TestClient(app)
    refs = upload(c, {"Senior A.txt": b"Senior A, Python"})
    job = c.post("/api/screen", json={"jd_text": JD, "resumes": refs}).json()
    assert job["rule_set_id"] is None and job["policy"] is None
    assert wait_done(c, job["id"])["status"] == "done"


def test_unknown_rule_set_is_refused(local_mode):
    c = TestClient(app)
    refs = upload(c, {"a.txt": b"A, Python"})
    assert c.post("/api/screen", json={"jd_text": JD, "resumes": refs, "rule_set_id": "nope"}).status_code == 404


def test_agents_use_the_given_policy_not_the_global_one(local_mode, monkeypatch):
    policy.save(ScreeningPolicy(strictness="lenient"))
    seen = []
    monkeypatch.setattr(agents, "_match_prompt", lambda *a, **k: "x")
    monkeypatch.setattr(agents, "_structured",
                        lambda name, model, prompt, *a: seen.append(prompt) or (_ for _ in ()).throw(RuntimeError("stop")))
    with pytest.raises(RuntimeError):
        agents._judge_once(None, None, [], "", ScreeningPolicy(strictness="strict"))  # noqa
    assert "Be strict" in seen[0] and "Be lenient" not in seen[0]
