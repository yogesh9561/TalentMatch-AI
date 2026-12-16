"""End-to-end API flow in local mode: roles, direct uploads, screening, reports."""
import time

from fastapi.testclient import TestClient

from app.main import app

JD = "Senior Backend Engineer. 5+ years Python and AWS required. Docker nice to have."


def upload(c: TestClient, files: dict[str, bytes]) -> list[dict]:
    tickets = c.post("/api/uploads", json={"files": [{"name": n, "size": len(b)} for n, b in files.items()]})
    assert tickets.status_code == 200, tickets.text
    out = []
    for t in tickets.json():
        r = c.put(t["url"], content=files[t["name"]], headers=t["headers"])
        assert r.status_code == 200, r.text
        out.append({"key": t["key"], "filename": t["name"]})
    return out


def wait_done(c: TestClient, job_id: str) -> dict:
    for _ in range(100):
        j = c.get(f"/api/jobs/{job_id}").json()
        if j["status"] != "processing":
            return j
        time.sleep(0.05)
    raise AssertionError("job did not finish")


def test_role_crud_and_screen_with_saved_role(local_mode):
    jd_calls = local_mode
    c = TestClient(app)

    r = c.post("/api/roles", json={"title": "Backend Engineer", "department": "Platform", "jd_text": JD})
    assert r.status_code == 201, r.text
    role = r.json()
    assert role["profile"]["role_title"] == "Backend Engineer"
    assert len(jd_calls) == 1

    assert [x["id"] for x in c.get("/api/roles").json()] == [role["id"]]

    # Renaming doesn't re-run the JD agent; changing the JD does.
    r = c.put(f"/api/roles/{role['id']}", json={"title": "Sr Backend Engineer", "department": "Platform"})
    assert r.json()["title"] == "Sr Backend Engineer" and len(jd_calls) == 1
    r = c.put(f"/api/roles/{role['id']}", json={"title": "Sr Backend Engineer", "jd_text": JD + " Kubernetes."})
    assert len(jd_calls) == 2

    refs = upload(c, {"Senior Jane.txt": b"Senior Jane, 8 years Python", "Junior Sam.txt": b"Junior Sam, 1 year"})
    job = c.post("/api/screen", json={"role_id": role["id"], "resumes": refs}).json()
    assert job["role_title"] == "Sr Backend Engineer"
    assert job["job_profile"] is not None  # comes from the saved role

    done = wait_done(c, job["id"])
    assert done["status"] == "done" and done["completed"] == 2
    assert len(jd_calls) == 2  # saved role => JD agent not called again
    scores = sorted(x["match"]["match_score"] for x in done["candidates"])
    assert scores == [40, 90]

    for fmt in ("pdf", "json", "txt"):
        rep = c.get(f"/api/jobs/{job['id']}/report?format={fmt}")
        assert rep.status_code == 200 and len(rep.content) > 100

    assert c.delete(f"/api/roles/{role['id']}").status_code == 204
    assert c.get(f"/api/roles/{role['id']}").status_code == 404


def test_screen_with_pasted_and_uploaded_jd(local_mode):
    c = TestClient(app)
    refs = upload(c, {"Senior A.txt": b"Senior A, Python"})

    job = c.post("/api/screen", json={"jd_text": JD, "resumes": refs}).json()
    assert wait_done(c, job["id"])["status"] == "done"

    jd_ref = upload(c, {"jd.txt": JD.encode()})[0]
    job = c.post("/api/screen", json={"jd_key": jd_ref["key"], "resumes": refs}).json()
    done = wait_done(c, job["id"])
    assert done["status"] == "done" and done["job_profile"]["role_title"] == "Backend Engineer"


def test_validation(local_mode):
    c = TestClient(app)
    refs = upload(c, {"a.txt": b"A, Python"})
    # two sources
    assert c.post("/api/screen", json={"jd_text": JD, "role_id": "x", "resumes": refs}).status_code == 400
    # unknown role
    assert c.post("/api/screen", json={"role_id": "nope", "resumes": refs}).status_code == 404
    # bad key
    bad = [{"key": "../../etc/passwd", "filename": "a.txt"}]
    assert c.post("/api/screen", json={"jd_text": JD, "resumes": bad}).status_code == 400
    # file types / size
    assert c.post("/api/uploads", json={"files": [{"name": "a.doc", "size": 5}]}).status_code == 400
    assert c.post("/api/uploads", json={"files": [{"name": "a.pdf", "size": 50 * 1024 * 1024}]}).status_code == 413
    # forged upload token
    t = c.post("/api/uploads", json={"files": [{"name": "b.txt", "size": 3}]}).json()[0]
    assert c.put(t["url"].split("?")[0] + "?token=forged", content=b"abc").status_code == 403
    # short JD for role
    assert c.post("/api/roles", json={"title": "X role", "jd_text": "too short"}).status_code == 400


def test_unreadable_resume_marks_error_but_job_finishes(local_mode):
    c = TestClient(app)
    refs = upload(c, {"empty.txt": b"   ", "Senior B.txt": b"Senior B, Python"})
    job = c.post("/api/screen", json={"jd_text": JD, "resumes": refs}).json()
    done = wait_done(c, job["id"])
    assert done["status"] == "done" and done["completed"] == 2
    errs = [x for x in done["candidates"] if x["status"] == "error"]
    assert len(errs) == 1 and "No extractable text" in errs[0]["error"]


def test_roles_persist_across_restart(local_mode):
    from tests.conftest import reset_caches

    c = TestClient(app)
    c.post("/api/roles", json={"title": "Data Engineer", "jd_text": JD})
    reset_caches()  # simulates a process restart
    assert [r["title"] for r in TestClient(app).get("/api/roles").json()] == ["Data Engineer"]
