"""TA Candidate module: person records, duplicates, CV parsing, listing, favorites, stats."""
import pytest
from fastapi.testclient import TestClient

from app import agents
from app.main import app
from app.schemas import TACandidateDraft
from tests.test_local import upload


@pytest.fixture
def c(local_mode):
    return TestClient(app, raise_server_exceptions=True)


def body(email="rahul@example.com", first="Rahul", last="Verma", phone="+91 98765 43210", **over):
    return {"first_name": first, "last_name": last, "email": email, "phone": phone,
            "location": "Pune", "current_company": "Acme", "current_designation": "Engineer",
            "total_experience_years": 5, "source": "linkedin", "skills": ["Python", "AWS"], **over}


def make(c, **over):
    (ref,) = upload(c, {"cv.pdf": b"%PDF-1.4 resume"})
    payload = body(**over)
    payload["resume"] = {"name": "cv.pdf", "storage_key": ref["key"], "file_type": "application/pdf",
                         "file_size": 17, "kind": "resume"}
    r = c.post("/api/ta/candidates", json=payload)
    assert r.status_code == 201, r.text
    return r.json()


# ---------------------------------------------------------------- creation + ids

def test_create_generates_sequential_codes(c):
    a = make(c)
    b = make(c, email="sneha@example.com", first="Sneha", last="Rao", phone="+91 90000 11111")
    assert a["code"] == "CAN-1001" and b["code"] == "CAN-1002"
    assert a["activity"][0]["action"] == "created" and a["gender"] == "unspecified"
    assert len(a["documents"]) == 1 and a["documents"][0]["kind"] == "resume"


def test_create_without_resume_is_refused(c):
    r = c.post("/api/ta/candidates", json=body(email="noresume@example.com", first="NoCv",
                                               phone="+91 90000 00000"))
    assert r.status_code == 422 and "resume" in r.json()["detail"].lower()
    assert c.get("/api/ta/candidates").json()["total"] == 0


def test_invalid_bodies_are_422(c):
    assert c.post("/api/ta/candidates", json={}).status_code == 422
    assert c.post("/api/ta/candidates", json={"first_name": "A", "email": "x"}).status_code == 422
    assert c.post("/api/ta/candidates", json={"first_name": "A", "email": "a@b.c",
                                              "source": "nowhere"}).status_code == 422


def test_unknown_ids_are_404(c):
    assert c.get("/api/ta/candidates/nope").status_code == 404
    assert c.post("/api/ta/candidates/nope/notes", json={"note": "hi"}).status_code == 404
    assert c.post("/api/ta/candidates/nope/favorite").status_code == 404


# ---------------------------------------------------------------- duplicates

def test_duplicate_email_is_rejected_with_existing_record(c):
    make(c)
    r = c.post("/api/ta/candidates", json=body(email="  RAHUL@Example.com ", first="Other"))
    assert r.status_code == 409 and "CAN-1001" in r.json()["detail"]


def test_duplicate_phone_is_rejected(c):
    make(c)
    r = c.post("/api/ta/candidates", json=body(email="new@example.com", first="New", phone="+919876543210"))
    assert r.status_code == 409


def test_check_duplicate_exact_and_possible(c):
    make(c)
    exact = c.get("/api/ta/candidates/check-duplicate", params={"email": "rahul@example.com"}).json()
    assert exact["match"] == "exact_email" and exact["candidate"]["code"] == "CAN-1001"
    possible = c.get("/api/ta/candidates/check-duplicate", params={"name": "rahul verma"}).json()
    assert possible["match"] == "possible"
    none = c.get("/api/ta/candidates/check-duplicate", params={"email": "zz@example.com"}).json()
    assert none["match"] is None


def test_update_to_another_candidates_email_is_409(c):
    a = make(c)
    make(c, email="sneha@example.com", first="Sneha", phone="+91 90000 11111")
    r = c.put(f"/api/ta/candidates/{a['id']}", json=body(email="sneha@example.com"))
    assert r.status_code == 409
    ok = c.put(f"/api/ta/candidates/{a['id']}", json=body(location="Mumbai"))
    assert ok.status_code == 200 and ok.json()["location"] == "Mumbai"
    assert ok.json()["activity"][-1]["action"] == "updated"


def test_extra_profile_fields_round_trip(c):
    a = make(c, gender="female", date_of_birth="1994-06-11", current_salary=900000, expected_salary=1200000,
             linkedin_url="https://linkedin.com/in/sneha-rao", github_url="https://github.com/sneha-rao",
             notice_period_days=30)
    assert a["gender"] == "female" and a["date_of_birth"] == "1994-06-11"
    assert a["current_salary"] == 900000 and a["expected_salary"] == 1200000
    assert a["linkedin_url"].endswith("sneha-rao")


# ---------------------------------------------------------------- status + notes

def test_status_patch_and_note(c):
    a = make(c)
    r = c.post(f"/api/ta/candidates/{a['id']}/notes", json={"note": "Strong in Python"})
    assert r.status_code == 200 and r.json()["notes"][0]["note"] == "Strong in Python"


# ---------------------------------------------------------------- CV parsing (extraction never saves)

def fake_draft(**over):
    base = dict(first_name="Rahul", last_name="Verma", email="rahul@example.com", phone="+91 98765 43210",
                location="Pune", current_company="Acme", current_designation="Engineer",
                total_experience_years=6, skills=["Python", "AWS"], education=[], experience=[],
                missing_fields=["phone"], unverified_fields=[])
    return TACandidateDraft(**(base | over))


def test_parse_cv_returns_draft_and_duplicate_without_saving(c, monkeypatch):
    monkeypatch.setattr(agents, "run_candidate_draft_agent", lambda _t: fake_draft())
    files = {"cv.txt": b"Rahul Verma rahul@example.com +91 98765 43210 Python AWS at Acme. " + b"x" * 60}
    (ref,) = upload(c, files)
    make(c)  # existing candidate with the same email
    r = c.post("/api/ta/candidates/parse-cv", json={"cv_key": ref["key"]})
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["draft"]["email"] == "rahul@example.com"
    assert body["duplicate"]["match"] == "exact_email"
    assert c.get("/api/ta/candidates").json()["total"] == 1  # nothing was created by parsing


def test_parse_cv_agent_failure_is_friendly_not_500(c, monkeypatch):
    def boom(_t):
        raise RuntimeError("TokenRetrievalError: sso token expired")
    monkeypatch.setattr(agents, "run_candidate_draft_agent", boom)
    (ref,) = upload(c, {"cv.txt": b"Rahul Verma Python AWS engineer at Acme, 6 years. " + b"y" * 60})
    r = c.post("/api/ta/candidates/parse-cv", json={"cv_key": ref["key"]})
    assert r.status_code == 502 and "manually" in r.json()["detail"]


def test_parse_cv_bad_key_and_scanned_resume(c):
    assert c.post("/api/ta/candidates/parse-cv", json={"cv_key": "uploads/../etc/passwd"}).status_code == 400
    assert c.post("/api/ta/candidates/parse-cv", json={"cv_key": "uploads/2020/01/01/none.pdf"}).status_code == 400
    (ref,) = upload(c, {"empty.txt": b"   "})
    r = c.post("/api/ta/candidates/parse-cv", json={"cv_key": ref["key"]})
    assert r.status_code == 422 and "scanned" in r.json()["detail"]


def test_draft_grounding_clears_invented_contact_details():
    draft = fake_draft(email="invented@example.com", phone="+91 11111 11111", skills=["Python", "COBOL"],
                       current_company="", missing_fields=[], unverified_fields=[])
    text = "Rahul Verma lives in Pune. Skills: Python. rahul@real.example +91 98765 43210"
    grounded = agents._ground_ta_draft(draft, text)
    assert grounded.email == "" and grounded.phone == ""          # neither appears literally
    assert grounded.first_name == "Rahul"
    assert "email" in grounded.unverified_fields and "phone" in grounded.unverified_fields
    assert "COBOL" not in grounded.skills and grounded.skills == ["Python"]
    assert "email" in grounded.missing_fields and "current_company" in grounded.missing_fields


# ---------------------------------------------------------------- documents

def test_documents_attach_and_download(c):
    a = make(c)
    files = {"resume.pdf": b"%PDF-1.4 fake"}
    (ref,) = upload(c, files)
    doc = {"name": "resume.pdf", "storage_key": ref["key"], "file_type": "application/pdf",
           "file_size": 15, "kind": "resume"}
    r = c.post(f"/api/ta/candidates/{a['id']}/documents", json=doc)
    assert r.status_code == 200
    docs = r.json()["documents"]
    assert len(docs) == 2  # creation resume (kept as an older version) + the newly attached one
    assert docs[-1]["name"] == "resume.pdf" and docs[-1]["kind"] == "resume"
    doc_id = docs[-1]["id"]
    dl = c.get(f"/api/ta/candidates/{a['id']}/documents/{doc_id}/download")
    assert dl.status_code == 200 and dl.content.startswith(b"%PDF-")
    # a second resume marks a replacement in the activity log
    (ref2,) = upload(c, {"resume2.pdf": b"%PDF-1.4 second"})
    doc2 = {**doc, "name": "resume2.pdf", "storage_key": ref2["key"]}
    r2 = c.post(f"/api/ta/candidates/{a['id']}/documents", json=doc2)
    assert r2.status_code == 200
    assert r2.json()["activity"][-1]["action"] == "resume_replaced"
    assert c.post(f"/api/ta/candidates/{a['id']}/documents",
                  json={"name": "x.pdf", "storage_key": "uploads/../../etc/passwd",
                        "file_type": "", "file_size": 1}).status_code == 400


# ---------------------------------------------------------------- listing, favorites, stats

def test_list_filters_search_sort_and_pagination(c):
    make(c)
    make(c, email="sneha@example.com", first="Sneha", last="Rao", phone="+91 90000 11111",
         skills=["Java"], total_experience_years=2)
    r = c.get("/api/ta/candidates", params={"q": "rahul"}).json()
    assert r["total"] == 1 and r["items"][0]["code"] == "CAN-1001"
    assert c.get("/api/ta/candidates", params={"skill": "java"}).json()["total"] == 1
    assert c.get("/api/ta/candidates", params={"min_exp": 3}).json()["total"] == 1
    assert c.get("/api/ta/candidates", params={"page_size": 1, "page": 2}).json()["total"] == 2
    assert len(c.get("/api/ta/candidates", params={"page_size": 1}).json()["items"]) == 1
    # stage filters (Rejected / Shortlisted / Interview …) come from the Application module: empty for now
    stage = c.get("/api/ta/candidates", params={"stage": "shortlisted"}).json()
    assert stage["total"] == 0 and stage["items"] == []
    names = [f"{i['first_name']} {i['last_name']}" for i in
             c.get("/api/ta/candidates", params={"sort": "name"}).json()["items"]]
    assert names == ["Rahul Verma", "Sneha Rao"]


def test_favorites_are_per_user_and_drive_starred_filter_and_stats(c):
    a = make(c)
    assert c.post(f"/api/ta/candidates/{a['id']}/favorite", json={"note": "keep"}).status_code == 204
    assert c.get("/api/ta/candidates", params={"starred_only": "true"}).json()["total"] == 1
    assert c.get("/api/ta/candidates/summary").json()["starred"] == 1
    r = c.get(f"/api/ta/candidates/{a['id']}")
    assert any(act["action"] == "starred" for act in r.json()["activity"])
    assert c.delete(f"/api/ta/candidates/{a['id']}/favorite").status_code == 204
    assert c.get("/api/ta/candidates", params={"starred_only": "true"}).json()["total"] == 0


def test_favorites_endpoint_lists_starred_ids(c):
    a = make(c)
    assert c.get("/api/ta/candidates/favorites").json() == []
    assert c.post(f"/api/ta/candidates/{a['id']}/favorite", json={"note": "keep"}).status_code == 204
    assert c.get("/api/ta/candidates/favorites").json() == [a["id"]]
    assert c.delete(f"/api/ta/candidates/{a['id']}/favorite").status_code == 204
    assert c.get("/api/ta/candidates/favorites").json() == []


def test_dashboard_stats_counts_real_records(c):
    make(c)
    make(c, email="sneha@example.com", first="Sneha", phone="+91 90000 11111")
    s = c.get("/api/ta/candidates/summary").json()
    assert s["total"] == 2 and s["new_this_week"] == 2 and s["starred"] == 0
    assert s["in_process"] is None and s["rejected"] is None and s["hired"] is None


# ---------------------------------------------------------------- application-module hand-offs

def test_application_stubs_are_explicit(c):
    a = make(c)
    view = c.get(f"/api/ta/candidates/{a['id']}/applications")
    assert view.status_code == 200 and view.json()["items"] == []
    r = c.post("/api/ta/candidates/bulk-assign",
               json={"job_id": "JOB-201", "candidate_ids": [a["id"]]})
    assert r.status_code == 501
    r = c.post("/api/ta/applications/bulk",
               json={"job_id": "JOB-201", "candidate_ids": [a["id"]]})
    assert r.status_code == 501
    assert c.get("/api/ta/jobs").status_code == 501


# ---------------------------------------------------------------- delete

def test_delete_removes_candidate_star_and_frees_email(c):
    cand = make(c)
    assert c.post(f"/api/ta/candidates/{cand['id']}/favorite").status_code == 204
    assert c.get("/api/ta/candidates/summary").json()["starred"] == 1

    assert c.delete(f"/api/ta/candidates/{cand['id']}").status_code == 204

    assert c.get(f"/api/ta/candidates/{cand['id']}").status_code == 404
    stats = c.get("/api/ta/candidates/summary").json()
    assert stats["total"] == 0 and stats["starred"] == 0
    assert c.get("/api/ta/candidates/favorites").json() == []
    # the same person can be added again
    assert make(c)["email"] == "rahul@example.com"


def test_delete_unknown_candidate_is_404(c):
    assert c.delete("/api/ta/candidates/nope").status_code == 404
