/**
 * Minimal Amazon Cognito client (username + password), no SDK.
 * Talks to the public Cognito IDP endpoint with the app client id the backend publishes at /api/config.
 *
 * Tokens live in localStorage so the session survives reloads and new tabs. The access token lasts 1 hour
 * and is renewed silently with the refresh token (30 days) until the user signs out or it is revoked.
 */

export interface AuthConfig {
  region: string;
  client_id: string;
}

interface Session {
  accessToken: string;
  /** epoch ms */
  expiresAt: number;
  refreshToken: string;
  username: string;
}

export type SignInResult =
  | { kind: "signed-in" }
  | { kind: "new-password-required"; username: string; session: string };

/** Message safe to show to the user. */
export class AuthError extends Error {
  constructor(
    message: string,
    /** Cognito error type, e.g. "NotAuthorizedException". Absent for network problems. */
    public code?: string,
  ) {
    super(message);
  }
}

const STORAGE_KEY = "tm:session";
let config: AuthConfig | null = null;
let session: Session | null = null;
let refreshing: Promise<Session | null> | null = null;
const listeners = new Set<() => void>();

const emit = () => listeners.forEach((l) => l());
export const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

// ------------------------------------------------------------------ config

/** Loads /api/config. Resolves to null when the server has auth turned off (local development). */
export async function loadConfig(): Promise<AuthConfig | null> {
  let res: Response;
  try {
    res = await fetch("/api/config");
  } catch {
    throw new AuthError("Can't reach the TalentMatch service. Check your connection and try again.");
  }
  if (!res.ok) throw new AuthError("The TalentMatch service isn't responding. Please try again shortly.");
  const body = (await res.json()) as { auth: AuthConfig | null };
  config = body.auth;
  session = config ? readStored() : null;
  return config;
}

function readStored(): Session | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? (JSON.parse(raw) as Session) : null;
  } catch {
    return null;
  }
}

function store(next: Session | null) {
  session = next;
  if (next) localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  else localStorage.removeItem(STORAGE_KEY);
  emit();
}

// ------------------------------------------------------------------ Cognito calls

interface CognitoResult {
  AccessToken?: string;
  RefreshToken?: string;
  ExpiresIn?: number;
}
interface CognitoResponse {
  AuthenticationResult?: CognitoResult;
  ChallengeName?: string;
  Session?: string;
  ChallengeParameters?: Record<string, string>;
}

async function cognito(target: string, body: unknown): Promise<CognitoResponse> {
  if (!config) throw new AuthError("Sign-in isn't configured.");
  let res: Response;
  try {
    res = await fetch(`https://cognito-idp.${config.region}.amazonaws.com/`, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-amz-json-1.1",
        "X-Amz-Target": `AWSCognitoIdentityProviderService.${target}`,
      },
      body: JSON.stringify(body),
    });
  } catch {
    throw new AuthError("Can't reach the sign-in service. Check your connection and try again.");
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const type = String(data.__type ?? "").split("#").pop() ?? "";
    throw new AuthError(friendly(type, String(data.message ?? "")), type);
  }
  return data as CognitoResponse;
}

function friendly(type: string, message: string): string {
  const t = type.split("#").pop() ?? type;
  switch (t) {
    case "NotAuthorizedException":
    case "UserNotFoundException":
      // Cognito reuses this for expired temporary passwords, disabled users and revoked tokens.
      return /expired/i.test(message)
        ? "Your temporary password has expired. Ask an administrator to reset it."
        : /disabled/i.test(message)
          ? "This account has been disabled. Contact your administrator."
          : "Incorrect username or password.";
    case "PasswordResetRequiredException":
      return "You need to reset your password. Contact your administrator.";
    case "UserNotConfirmedException":
      return "This account isn't confirmed yet. Contact your administrator.";
    case "InvalidPasswordException":
      return message.replace(/^.*?:\s*/, "") || "That password doesn't meet the requirements.";
    case "TooManyRequestsException":
    case "LimitExceededException":
      return "Too many attempts. Wait a minute and try again.";
    case "InvalidParameterException":
      return "Check the username and password and try again.";
    default:
      return "Couldn't sign in. Please try again.";
  }
}

function toSession(r: CognitoResult, username: string, fallbackRefresh?: string): Session {
  if (!r.AccessToken || !(r.RefreshToken ?? fallbackRefresh)) throw new AuthError("Sign-in failed. Please try again.");
  return {
    accessToken: r.AccessToken,
    refreshToken: (r.RefreshToken ?? fallbackRefresh)!,
    expiresAt: Date.now() + (r.ExpiresIn ?? 3600) * 1000,
    username,
  };
}

// ------------------------------------------------------------------ public API

export async function signIn(username: string, password: string): Promise<SignInResult> {
  const name = username.trim();
  const res = await cognito("InitiateAuth", {
    AuthFlow: "USER_PASSWORD_AUTH",
    ClientId: config!.client_id,
    AuthParameters: { USERNAME: name, PASSWORD: password },
  });
  if (res.ChallengeName === "NEW_PASSWORD_REQUIRED" && res.Session) {
    return { kind: "new-password-required", username: name, session: res.Session };
  }
  if (!res.AuthenticationResult) throw new AuthError("This account needs extra steps that aren't supported here.");
  store(toSession(res.AuthenticationResult, name));
  return { kind: "signed-in" };
}

/** Admin-created users must replace their temporary password on first sign-in. */
export async function completeNewPassword(username: string, newPassword: string, challengeSession: string) {
  const res = await cognito("RespondToAuthChallenge", {
    ChallengeName: "NEW_PASSWORD_REQUIRED",
    ClientId: config!.client_id,
    Session: challengeSession,
    ChallengeResponses: { USERNAME: username, NEW_PASSWORD: newPassword },
  });
  if (!res.AuthenticationResult) throw new AuthError("Couldn't finish setting your password. Please sign in again.");
  store(toSession(res.AuthenticationResult, username));
}

export async function signOut() {
  const s = session;
  store(null);
  if (s && config) {
    // Revoke server-side so the refresh token can't be reused. Best effort.
    await cognito("RevokeToken", { ClientId: config.client_id, Token: s.refreshToken }).catch(() => {});
  }
}

export const currentUser = () => session?.username ?? null;
export const isSignedIn = () => session !== null;

async function refresh(): Promise<Session | null> {
  const s = session;
  if (!s) return null;
  try {
    const res = await cognito("InitiateAuth", {
      AuthFlow: "REFRESH_TOKEN_AUTH",
      ClientId: config!.client_id,
      AuthParameters: { REFRESH_TOKEN: s.refreshToken },
    });
    if (!res.AuthenticationResult) throw new AuthError("refresh failed");
    const next = toSession(res.AuthenticationResult, s.username, s.refreshToken);
    store(next);
    return next;
  } catch (e) {
    // Only a rejected refresh token ends the session; a network blip shouldn't log anyone out.
    if (e instanceof AuthError && (e.code === "NotAuthorizedException" || e.code === "PasswordResetRequiredException")) {
      store(null);
    }
    return null;
  }
}

/** Valid access token (renewed if it expires within a minute), or null if the user must sign in again. */
export async function getAccessToken(forceRefresh = false): Promise<string | null> {
  if (!config) return null;
  if (!session) return null;
  if (!forceRefresh && session.expiresAt - Date.now() > 60_000) return session.accessToken;
  refreshing ??= refresh().finally(() => {
    refreshing = null;
  });
  return (await refreshing)?.accessToken ?? null;
}

/** Called by the API layer when the server rejects the token and a refresh didn't help. */
export function expireSession() {
  if (session) store(null);
}

// Keep tabs in sync: signing out (or in) in one tab updates the others.
window.addEventListener("storage", (e) => {
  if (e.key !== STORAGE_KEY || !config) return;
  session = readStored();
  emit();
});
