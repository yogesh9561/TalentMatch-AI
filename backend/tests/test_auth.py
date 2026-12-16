"""Cognito token enforcement. Tokens are real RS256 JWTs signed with a throwaway key; only the key lookup is faked."""
import time
import types

import jwt
import pytest
from cryptography.hazmat.primitives.asymmetric import rsa
from fastapi import Request
from fastapi.testclient import TestClient

from app import auth
from app.config import settings
from app.main import app

POOL, CLIENT = "ap-south-1_TestPool1", "client123"
ISS = f"https://cognito-idp.ap-south-1.amazonaws.com/{POOL}"
KEY = rsa.generate_private_key(public_exponent=65537, key_size=2048)
OTHER_KEY = rsa.generate_private_key(public_exponent=65537, key_size=2048)


def token(key=KEY, **claims) -> str:
    body = {"iss": ISS, "token_use": "access", "client_id": CLIENT, "username": "alice", "sub": "sub-1",
            "exp": int(time.time()) + 600} | claims
    return jwt.encode({k: v for k, v in body.items() if v is not None}, key, algorithm="RS256")


@pytest.fixture
def secured(monkeypatch, local_mode):
    monkeypatch.setattr(settings, "cognito_user_pool_id", POOL)
    monkeypatch.setattr(settings, "cognito_client_id", CLIENT)
    monkeypatch.setattr(auth, "_jwks", lambda: types.SimpleNamespace(
        get_signing_key_from_jwt=lambda _t: types.SimpleNamespace(key=KEY.public_key())))
    return TestClient(app)


def bearer(t):
    return {"Authorization": f"Bearer {t}"}


def test_auth_off_means_open_api(local_mode):
    c = TestClient(app)
    assert c.get("/api/roles").status_code == 200
    assert c.get("/api/config").json() == {"auth": None}


def test_public_endpoints_need_no_token(secured):
    assert secured.get("/api/health").status_code == 200
    assert secured.get("/api/config").json() == {"auth": {"region": "ap-south-1", "client_id": CLIENT}}


def test_valid_token_is_accepted(secured):
    assert secured.get("/api/roles", headers=bearer(token())).status_code == 200


@pytest.mark.parametrize("path", ["/api/roles", "/api/candidates", "/api/jobs/x", "/api/jobs/x/report",
                                  "/api/candidates/a/b/resume", "/api/candidates/a/b/github"])
def test_every_protected_get_requires_a_token(secured, path):
    r = secured.get(path)
    assert r.status_code == 401 and r.headers["www-authenticate"] == "Bearer"


@pytest.mark.parametrize("method,path", [("post", "/api/screen"), ("post", "/api/roles"), ("post", "/api/uploads"),
                                         ("put", "/api/roles/x"), ("delete", "/api/roles/x"),
                                         ("delete", "/api/candidates/a/b"), ("post", "/api/candidates/a/b/github/analyze")])
def test_every_protected_write_requires_a_token(secured, method, path):
    assert secured.request(method.upper(), path).status_code == 401


@pytest.mark.parametrize("header", ["", "Bearer", "Bearer ", "Basic abc", "abc", "Token abc"])
def test_malformed_authorization_headers(secured, header):
    assert secured.get("/api/roles", headers={"Authorization": header}).status_code == 401


def test_scheme_is_case_insensitive(secured):
    assert secured.get("/api/roles", headers={"Authorization": f"bearer {token()}"}).status_code == 200


@pytest.mark.parametrize("label,t", [
    ("garbage", "not-a-jwt"),
    ("expired", token(exp=int(time.time()) - 5)),
    ("id token", token(token_use="id")),
    ("other app client", token(client_id="evil")),
    ("no client id", token(client_id=None)),
    ("wrong issuer", token(iss="https://evil.example/pool")),
    ("other pool", token(iss=ISS.replace("TestPool1", "OtherPool"))),
    ("wrong signing key", token(key=OTHER_KEY)),
    ("no expiry", token(exp=None)),
    ("no token_use", token(token_use=None)),
    ("alg none", jwt.encode({"iss": ISS, "token_use": "access", "client_id": CLIENT}, None, algorithm="none")),
])
def test_invalid_tokens_rejected(secured, label, t):
    r = secured.get("/api/roles", headers=bearer(t))
    assert r.status_code == 401, label
    assert "detail" in r.json()


def test_expired_token_has_a_clear_message(secured):
    r = secured.get("/api/roles", headers=bearer(token(exp=int(time.time()) - 5)))
    assert "expired" in r.json()["detail"].lower()


def test_key_lookup_failure_is_401_not_500(secured, monkeypatch):
    def broken():
        raise jwt.PyJWKClientError("cannot reach jwks")
    monkeypatch.setattr(auth, "_jwks", lambda: types.SimpleNamespace(get_signing_key_from_jwt=lambda _t: broken()))
    assert secured.get("/api/roles", headers=bearer(token())).status_code == 401


def test_cors_preflight_is_not_blocked(secured):
    r = secured.options("/api/roles", headers={
        "Origin": "http://localhost:5173", "Access-Control-Request-Method": "GET",
        "Access-Control-Request-Headers": "authorization"})
    assert r.status_code == 200


def test_spa_and_local_upload_paths_are_not_token_gated(secured):
    # the SPA is static; local uploads carry their own one-time token (a forged one is refused by that check)
    assert secured.put("/api/local-upload/uploads/x?token=bad", content=b"x").status_code in (403, 404)


def test_user_is_recorded_for_logging(secured):
    seen = {}
    orig = auth.require_user

    def spy(request: Request):
        out = orig(request)
        seen["user"] = getattr(request.state, "user", None)
        return out

    app.dependency_overrides[auth.require_user] = spy
    try:
        secured.get("/api/roles", headers=bearer(token(username="bob")))
    finally:
        app.dependency_overrides.clear()
    assert seen["user"] == "bob"
