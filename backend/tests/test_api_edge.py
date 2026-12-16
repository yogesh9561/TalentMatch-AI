"""Malformed and abusive requests: clear 4xx answers, never a 500."""
import pytest
from fastapi.testclient import TestClient

from app.config import settings
from app.main import app
from tests.test_local import JD, upload


@pytest.fixture
def c(local_mode):
    return TestClient(app, raise_server_exceptions=True)


# ---------------------------------------------------------------- roles

@pytest.mark.parametrize("body", [
    {},                                                         # nothing
    {"title": "x", "jd_text": JD},                              # title too short
    {"title": "T" * 121, "jd_text": JD},                        # title too long
    {"title": "Backend", "department": "D" * 81, "jd_text": JD},
    {"title": "Backend", "jd_text": "J" * 60001},               # JD too long
    {"title": 123, "jd_text": JD},                              # wrong type
    {"title": "Backend", "jd_text": ["not", "a", "string"]},
])
def test_invalid_role_bodies_are_422(c, body):
    assert c.post("/api/roles", json=body).status_code == 422


def test_role_with_neither_text_nor_file_is_400(c):
    r = c.post("/api/roles", json={"title": "Backend Engineer"})
    assert r.status_code == 400 and "job description" in r.json()["detail"].lower()


def test_malformed_json_is_422(c):
    r = c.post("/api/roles", content=b"{not json", headers={"Content-Type": "application/json"})
    assert r.status_code == 422


def test_wrong_content_type_is_422(c):
    assert c.post("/api/roles", content=b"title=x", headers={"Content-Type": "text/plain"}).status_code == 422


def test_unknown_ids_are_404_for_every_verb(c):
    assert c.get("/api/roles/nope").status_code == 404
    assert c.put("/api/roles/nope", json={"title": "Backend Engineer"}).status_code == 404
    assert c.delete("/api/roles/nope").status_code == 404
    assert c.get("/api/jobs/nope").status_code == 404
    assert c.get("/api/candidates/nope/nope/github").status_code == 404
    assert c.post("/api/candidates/nope/nope/github/analyze").status_code == 404
    assert c.delete("/api/candidates/nope/nope").status_code == 404


def test_role_text_with_unicode_and_markup_round_trips_safely(c):
    jd = "Sénior Développeur 🚀 <script>alert(1)</script> — needs Python and AWS for 5+ years. Docker is a plus."
    r = c.post("/api/roles", json={"title": "Dév <b>Lead</b>", "jd_text": jd})
    assert r.status_code == 201 and r.json()["title"] == "Dév <b>Lead</b>"  # stored as data; the UI escapes it


# ---------------------------------------------------------------- uploads

@pytest.mark.parametrize("files,status", [
    ([], 422),
    ([{"name": "", "size": 5}], 422),
    ([{"name": "a.txt", "size": 0}], 422),
    ([{"name": "a.txt", "size": -1}], 422),
    ([{"name": "a.txt"}], 422),
    ([{"name": "a.exe", "size": 5}], 400),
    ([{"name": "a", "size": 5}], 400),
    ([{"name": "a.pdf", "size": 10 * 1024 * 1024 + 1}], 413),
])
def test_bad_upload_requests(c, files, status):
    assert c.post("/api/uploads", json={"files": files}).status_code == status


def test_too_many_files_rejected(c, monkeypatch):
    monkeypatch.setattr(settings, "max_resumes", 3)
    files = [{"name": f"{i}.txt", "size": 5} for i in range(5)]
    assert c.post("/api/uploads", json={"files": files}).status_code == 400


def test_hostile_filenames_become_safe_storage_keys(c):
    names = ["../../etc/passwd.txt", "a b/c\\d.txt", "x" * 240 + ".txt", "..txt", ".hidden.txt", "<script>.txt"]
    tickets = c.post("/api/uploads", json={"files": [{"name": n, "size": 5} for n in names]}).json()
    for t in tickets:
        key = t["key"]
        assert key.startswith("uploads/") and ".." not in key and "\\" not in key and " " not in key
        assert len(key) < 200 and key.count("/") == 5  # uploads/Y/M/D/<batch>/<file> -> no extra directories


def test_local_upload_rejects_oversized_replayed_and_unannounced_content(c, monkeypatch):
    t = c.post("/api/uploads", json={"files": [{"name": "a.txt", "size": 3}]}).json()[0]
    assert c.put(t["url"], content=b"123456789").status_code == 400          # more than announced
    t = c.post("/api/uploads", json={"files": [{"name": "a.txt", "size": 3}]}).json()[0]
    assert c.put(t["url"], content=b"abc").status_code == 200
    assert c.put(t["url"], content=b"abc").status_code == 403                # token is single use
    monkeypatch.setattr(settings, "max_file_mb", 0)
    t = c.post("/api/uploads", json={"files": [{"name": "a.txt", "size": 3}]})
    assert t.status_code == 413


def test_storage_layer_refuses_paths_outside_its_root(c):
    from app import services
    store = services.blobs()
    for key in ("../escape.txt", "uploads/../../escape.txt", "/etc/passwd"):
        with pytest.raises(ValueError):
            store.put(key, b"x", "text/plain")


def test_upload_url_with_encoded_traversal_is_refused(c):
    t = c.post("/api/uploads", json={"files": [{"name": "a.txt", "size": 3}]}).json()[0]
    escaped = t["url"].replace("uploads/", "uploads/%2e%2e/%2e%2e/", 1)  # survives URL normalisation
    assert c.put(escaped, content=b"abc").status_code in (400, 403, 404)


# ---------------------------------------------------------------- screening requests

def test_screen_validation(c, monkeypatch):
    refs = upload(c, {"a.txt": b"Senior A, Python"})
    assert c.post("/api/screen", json={"jd_text": JD, "resumes": []}).status_code == 422
    assert c.post("/api/screen", json={"jd_text": JD}).status_code == 422
    assert c.post("/api/screen", json={"resumes": refs}).status_code == 400            # no JD source
    assert c.post("/api/screen", json={"jd_text": "   ", "resumes": refs}).status_code == 400
    assert c.post("/api/screen", json={"jd_text": JD, "jd_key": refs[0]["key"], "resumes": refs}).status_code == 400
    for bad_key in ("etc/passwd", "../uploads/x", "uploads/../../x", ""):
        assert c.post("/api/screen", json={"jd_text": JD, "resumes": [{"key": bad_key, "filename": "a.txt"}]}).status_code in (400, 422)
    monkeypatch.setattr(settings, "max_resumes", 1)
    assert c.post("/api/screen", json={"jd_text": JD, "resumes": refs * 2}).status_code == 400


def test_job_description_file_that_was_never_uploaded_fails_the_job_cleanly(c):
    from tests.test_local import wait_done
    refs = upload(c, {"a.txt": b"Senior A, Python"})
    job = c.post("/api/screen", json={"jd_key": "uploads/2026/01/01/none/000-jd.txt", "resumes": refs}).json()
    done = wait_done(c, job["id"])
    assert done["status"] == "error" and "couldn't be read" in done["error"]


# ---------------------------------------------------------------- misc

def test_unknown_routes_and_methods(c):
    assert c.get("/api/does-not-exist").status_code == 404
    assert c.patch("/api/roles").status_code == 405
    assert c.get("/api/jobs/x/report?format=exe").status_code == 422


def test_health_reports_limits(c):
    body = c.get("/api/health").json()
    assert body["ok"] is True and body["max_resumes"] == settings.max_resumes


def test_security_relevant_headers_do_not_leak_server_details(c):
    r = c.get("/api/health")
    assert "x-powered-by" not in r.headers and "traceback" not in r.text.lower()
