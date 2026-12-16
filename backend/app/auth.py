"""Amazon Cognito access-token verification.

Default-deny: `require_user` is installed as an app-wide dependency, so every /api route needs a valid
token unless it is listed in PUBLIC_PATHS. When Cognito isn't configured (local dev) auth is skipped.
"""
from __future__ import annotations

import logging
from functools import lru_cache
from typing import Optional

import jwt
from fastapi import HTTPException, Request
from jwt import PyJWKClient

from .config import settings

log = logging.getLogger("auth")

# Reachable without a token: the SPA needs config to render the login page, and local uploads carry
# their own one-time token. Everything outside /api (the static SPA) is public too.
PUBLIC_PATHS = ("/api/health", "/api/config")
PUBLIC_PREFIXES = ("/api/local-upload/",)


def enabled() -> bool:
    return bool(settings.cognito_user_pool_id and settings.cognito_client_id)


def _region() -> str:
    # Pool ids look like "ap-south-1_AbCdEfGhI"
    return settings.cognito_user_pool_id.split("_", 1)[0]


def _issuer() -> str:
    return f"https://cognito-idp.{_region()}.amazonaws.com/{settings.cognito_user_pool_id}"


@lru_cache(maxsize=1)
def _jwks() -> PyJWKClient:
    # Caches signing keys in memory; re-fetches when it meets an unknown key id (key rotation).
    return PyJWKClient(f"{_issuer()}/.well-known/jwks.json", cache_keys=True, timeout=5)


def public_config() -> dict:
    """What the browser needs to talk to Cognito. None means auth is disabled."""
    if not enabled():
        return {"auth": None}
    return {"auth": {"region": _region(), "client_id": settings.cognito_client_id}}


def verify_token(token: str) -> dict:
    """Returns the token claims or raises HTTPException(401)."""
    try:
        key = _jwks().get_signing_key_from_jwt(token).key
        claims = jwt.decode(
            token, key, algorithms=["RS256"], issuer=_issuer(),
            options={"require": ["exp", "iss", "token_use"], "verify_aud": False},
        )
    except jwt.ExpiredSignatureError:
        raise HTTPException(401, "Your session has expired. Please sign in again.",
                            headers={"WWW-Authenticate": "Bearer"}) from None
    except (jwt.InvalidTokenError, jwt.PyJWKClientError) as e:
        log.info("Rejected token: %s", e)
        raise HTTPException(401, "Invalid sign-in token.", headers={"WWW-Authenticate": "Bearer"}) from None
    # Access tokens carry client_id (ID tokens carry aud); never accept an ID token or another app's token.
    if claims.get("token_use") != "access" or claims.get("client_id") != settings.cognito_client_id:
        raise HTTPException(401, "Invalid sign-in token.", headers={"WWW-Authenticate": "Bearer"})
    return claims


def require_user(request: Request) -> Optional[dict]:
    path = request.url.path
    if request.method == "OPTIONS" or not path.startswith("/api/") or path in PUBLIC_PATHS \
            or path.startswith(PUBLIC_PREFIXES) or not enabled():
        return None
    header = request.headers.get("authorization", "")
    scheme, _, token = header.partition(" ")
    if scheme.lower() != "bearer" or not token.strip():
        raise HTTPException(401, "Sign in required.", headers={"WWW-Authenticate": "Bearer"})
    claims = verify_token(token.strip())
    request.state.user = claims.get("username") or claims.get("sub")
    return claims
