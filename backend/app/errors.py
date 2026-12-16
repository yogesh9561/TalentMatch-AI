"""Classifies AWS/Bedrock failures and turns them into messages an HR user can act on."""


def is_throttle(e: BaseException) -> bool:
    msg = f"{type(e).__name__} {e}"
    return any(s in msg for s in ("Throttling", "TooManyRequests", "ServiceUnavailable", "ModelNotReady"))


def is_credentials(e: BaseException) -> bool:
    name, msg = type(e).__name__, str(e)
    return name in {"TokenRetrievalError", "NoCredentialsError", "UnauthorizedSSOTokenError", "SSOTokenLoadError"} \
        or "ExpiredToken" in msg or "UNSUPPORTED_KEY_FORMAT" in msg


def is_access_denied(e: BaseException) -> bool:
    return "AccessDenied" in str(e)


def is_permanent(e: BaseException) -> bool:
    """Retrying can't help (bad credentials, no permission)."""
    return is_credentials(e) or is_access_denied(e)


def friendly_error(e: BaseException) -> str:
    if is_credentials(e):
        return "The AI service credentials have expired. Ask your administrator to sign in to AWS again."
    if is_access_denied(e):
        return "The AI service denied access to the Nova model. Check Bedrock model access for this account."
    if is_throttle(e):
        return "The AI service is busy right now. Please try again in a minute."
    return "The AI service couldn't process this request. Please try again."
