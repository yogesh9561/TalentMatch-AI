import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const CONFIG = { auth: { region: "ap-south-1", client_id: "client-abc" } };
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const result = (over: Record<string, unknown> = {}) => ({
  AuthenticationResult: { AccessToken: "access-1", RefreshToken: "refresh-1", ExpiresIn: 3600, ...over },
});
const cognitoError = (type: string, message = "") => json({ __type: type, message }, 400);

type Auth = typeof import("./auth");
let auth: Auth;
let fetchMock: ReturnType<typeof vi.fn>;

/** Cognito calls made so far, as [target, body]. */
const calls = () =>
  fetchMock.mock.calls
    .filter(([url]) => String(url).includes("cognito-idp"))
    .map(([, init]) => [
      (init.headers as Record<string, string>)["X-Amz-Target"].split(".")[1],
      JSON.parse(init.body as string),
    ]);

/** Fresh module state (session, config) per test, as if the page had just loaded. */
async function boot(config: unknown = CONFIG, cognito: (target: string, body: any) => Response | Promise<Response> = () => json(result())) {
  vi.resetModules();
  fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    if (String(url) === "/api/config") return json(config);
    const target = (init!.headers as Record<string, string>)["X-Amz-Target"].split(".")[1];
    return cognito(target, JSON.parse(init!.body as string));
  });
  vi.stubGlobal("fetch", fetchMock);
  auth = await import("./auth");
  return auth;
}

beforeEach(() => localStorage.clear());
afterEach(() => vi.unstubAllGlobals());

describe("loadConfig", () => {
  it("returns null when the server has sign-in switched off", async () => {
    await boot({ auth: null });
    expect(await auth.loadConfig()).toBeNull();
    expect(await auth.getAccessToken()).toBeNull();
  });

  it("returns the Cognito settings when sign-in is on", async () => {
    await boot();
    expect(await auth.loadConfig()).toEqual(CONFIG.auth);
  });

  it("explains a network failure", async () => {
    await boot();
    fetchMock.mockRejectedValueOnce(new TypeError("offline"));
    await expect(auth.loadConfig()).rejects.toThrow(/Can't reach/);
  });

  it("explains a server failure", async () => {
    await boot();
    fetchMock.mockResolvedValueOnce(new Response("", { status: 502 }));
    await expect(auth.loadConfig()).rejects.toThrow(/isn't responding/);
  });

  it("restores a saved session after a reload", async () => {
    localStorage.setItem("tm:session", JSON.stringify({ accessToken: "saved", refreshToken: "r", expiresAt: Date.now() + 3_600_000, username: "alice" }));
    await boot();
    await auth.loadConfig();
    expect(auth.isSignedIn()).toBe(true);
    expect(auth.currentUser()).toBe("alice");
    expect(await auth.getAccessToken()).toBe("saved");
  });

  it("ignores a corrupted saved session", async () => {
    localStorage.setItem("tm:session", "{not json");
    await boot();
    await auth.loadConfig();
    expect(auth.isSignedIn()).toBe(false);
  });

  it("does not use a saved session when sign-in is off", async () => {
    localStorage.setItem("tm:session", JSON.stringify({ accessToken: "x", refreshToken: "r", expiresAt: Date.now() + 1e6, username: "u" }));
    await boot({ auth: null });
    await auth.loadConfig();
    expect(auth.isSignedIn()).toBe(false);
  });
});

describe("signIn", () => {
  it("signs in and stores the session", async () => {
    await boot();
    await auth.loadConfig();
    expect(await auth.signIn("alice", "Secret#12345")).toEqual({ kind: "signed-in" });
    expect(auth.isSignedIn()).toBe(true);
    expect(auth.currentUser()).toBe("alice");
    expect(await auth.getAccessToken()).toBe("access-1");
    expect(JSON.parse(localStorage.getItem("tm:session")!).refreshToken).toBe("refresh-1");
  });

  it("sends the right request to Cognito and trims the username", async () => {
    await boot();
    await auth.loadConfig();
    await auth.signIn("  alice  ", "pw");
    expect(calls()).toEqual([
      ["InitiateAuth", { AuthFlow: "USER_PASSWORD_AUTH", ClientId: "client-abc", AuthParameters: { USERNAME: "alice", PASSWORD: "pw" } }],
    ]);
    const [url, init] = fetchMock.mock.calls.at(-1)!;
    expect(url).toBe("https://cognito-idp.ap-south-1.amazonaws.com/");
    expect(init.headers["Content-Type"]).toBe("application/x-amz-json-1.1");
  });

  it("notifies subscribers when the session changes", async () => {
    await boot();
    await auth.loadConfig();
    const listener = vi.fn();
    const off = auth.subscribe(listener);
    await auth.signIn("alice", "pw");
    expect(listener).toHaveBeenCalledTimes(1);
    off();
    await auth.signOut();
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["NotAuthorizedException", "Incorrect username or password.", "Incorrect username or password."],
    ["UserNotFoundException", "User does not exist.", "Incorrect username or password."],
    ["NotAuthorizedException", "Temporary password has expired and must be reset by an administrator.", "temporary password has expired"],
    ["NotAuthorizedException", "User is disabled.", "disabled"],
    ["PasswordResetRequiredException", "", "reset your password"],
    ["UserNotConfirmedException", "", "isn't confirmed"],
    ["TooManyRequestsException", "", "Too many attempts"],
    ["LimitExceededException", "", "Too many attempts"],
    ["InvalidParameterException", "", "Check the username"],
    ["SomethingNewException", "", "Couldn't sign in"],
  ])("maps %s (%s) to a friendly message", async (type, message, expected) => {
    await boot(CONFIG, () => cognitoError(type, message));
    await auth.loadConfig();
    const err = await auth.signIn("alice", "pw").catch((e) => e);
    expect(err).toBeInstanceOf(auth.AuthError);
    expect(err.message.toLowerCase()).toContain(expected.toLowerCase());
    expect(err.code).toBe(type);
    expect(auth.isSignedIn()).toBe(false);
  });

  it("never reveals raw AWS wording or stack details", async () => {
    await boot(CONFIG, () => cognitoError("NotAuthorizedException", "arn:aws:cognito-idp:... secret detail"));
    await auth.loadConfig();
    const err = await auth.signIn("a", "b").catch((e) => e);
    expect(err.message).not.toMatch(/arn:|secret/);
  });

  it("explains a network failure while signing in", async () => {
    await boot();
    await auth.loadConfig();
    fetchMock.mockRejectedValueOnce(new TypeError("offline"));
    await expect(auth.signIn("a", "b")).rejects.toThrow(/Can't reach the sign-in service/);
  });

  it("copes with a non-JSON error from Cognito", async () => {
    await boot(CONFIG, () => new Response("<html>bad gateway</html>", { status: 502 }));
    await auth.loadConfig();
    await expect(auth.signIn("a", "b")).rejects.toThrow(/Couldn't sign in/);
  });

  it("rejects a response that has no tokens or an unsupported challenge", async () => {
    await boot(CONFIG, () => json({ ChallengeName: "SMS_MFA", Session: "s" }));
    await auth.loadConfig();
    await expect(auth.signIn("a", "b")).rejects.toThrow(/extra steps/);
    await boot(CONFIG, () => json({ AuthenticationResult: { ExpiresIn: 3600 } }));
    await auth.loadConfig();
    await expect(auth.signIn("a", "b")).rejects.toThrow(/Sign-in failed/);
  });
});

describe("first sign-in with a temporary password", () => {
  const challenge = (target: string) =>
    target === "InitiateAuth" ? json({ ChallengeName: "NEW_PASSWORD_REQUIRED", Session: "sess-1" }) : json(result({ AccessToken: "access-new" }));

  it("asks for a new password, then completes the sign-in", async () => {
    await boot(CONFIG, challenge);
    await auth.loadConfig();
    const step = await auth.signIn("admin", "Temp#Pass123");
    expect(step).toEqual({ kind: "new-password-required", username: "admin", session: "sess-1" });
    expect(auth.isSignedIn()).toBe(false);

    await auth.completeNewPassword("admin", "Brand#New12345", "sess-1");
    expect(calls().at(-1)).toEqual(["RespondToAuthChallenge", {
      ChallengeName: "NEW_PASSWORD_REQUIRED", ClientId: "client-abc", Session: "sess-1",
      ChallengeResponses: { USERNAME: "admin", NEW_PASSWORD: "Brand#New12345" },
    }]);
    expect(await auth.getAccessToken()).toBe("access-new");
  });

  it("shows Cognito's password rule when the new password is refused", async () => {
    await boot(CONFIG, (t) => t === "InitiateAuth" ? challenge(t) : cognitoError("InvalidPasswordException",
      "Password did not conform with policy: Password must have symbol characters"));
    await auth.loadConfig();
    await auth.signIn("admin", "Temp#Pass123");
    await expect(auth.completeNewPassword("admin", "weak", "sess-1")).rejects.toThrow(/Password must have symbol characters/);
    expect(auth.isSignedIn()).toBe(false);
  });
});

describe("token renewal", () => {
  const aged = (ms: number) =>
    localStorage.setItem("tm:session", JSON.stringify({ accessToken: "old", refreshToken: "refresh-1", expiresAt: Date.now() + ms, username: "alice" }));

  it("keeps using a token that is still fresh without calling Cognito", async () => {
    aged(30 * 60_000);
    await boot();
    await auth.loadConfig();
    expect(await auth.getAccessToken()).toBe("old");
    expect(calls()).toHaveLength(0);
  });

  it("renews a token that expires within a minute and keeps the refresh token", async () => {
    aged(30_000);
    await boot(CONFIG, () => json({ AuthenticationResult: { AccessToken: "fresh", ExpiresIn: 3600 } })); // no new refresh token
    await auth.loadConfig();
    expect(await auth.getAccessToken()).toBe("fresh");
    expect(calls()[0]).toEqual(["InitiateAuth", { AuthFlow: "REFRESH_TOKEN_AUTH", ClientId: "client-abc", AuthParameters: { REFRESH_TOKEN: "refresh-1" } }]);
    expect(JSON.parse(localStorage.getItem("tm:session")!).refreshToken).toBe("refresh-1");
  });

  it("renews on demand even if the token looks fresh (server said 401)", async () => {
    aged(30 * 60_000);
    await boot();
    await auth.loadConfig();
    expect(await auth.getAccessToken(true)).toBe("access-1");
  });

  it("shares one renewal between simultaneous requests", async () => {
    aged(1_000);
    await boot();
    await auth.loadConfig();
    const tokens = await Promise.all([auth.getAccessToken(), auth.getAccessToken(), auth.getAccessToken()]);
    expect(tokens).toEqual(["access-1", "access-1", "access-1"]);
    expect(calls()).toHaveLength(1);
  });

  it("signs the user out when the refresh token is rejected", async () => {
    aged(1_000);
    await boot(CONFIG, () => cognitoError("NotAuthorizedException", "Refresh Token has expired"));
    await auth.loadConfig();
    expect(await auth.getAccessToken()).toBeNull();
    expect(auth.isSignedIn()).toBe(false);
    expect(localStorage.getItem("tm:session")).toBeNull();
  });

  it("stays signed in when renewal fails only because the network is down", async () => {
    aged(1_000);
    await boot();
    await auth.loadConfig();
    fetchMock.mockRejectedValueOnce(new TypeError("offline"));
    expect(await auth.getAccessToken()).toBeNull();
    expect(auth.isSignedIn()).toBe(true);
    expect(await auth.getAccessToken()).toBe("access-1"); // works again once the network is back
  });

  it("returns no token when nobody is signed in", async () => {
    await boot();
    await auth.loadConfig();
    expect(await auth.getAccessToken()).toBeNull();
  });
});

describe("signing out", () => {
  it("clears the session immediately and revokes the refresh token on the server", async () => {
    await boot();
    await auth.loadConfig();
    await auth.signIn("alice", "pw");
    const done = auth.signOut();
    expect(auth.isSignedIn()).toBe(false); // instant, does not wait for the network
    await done;
    expect(calls().at(-1)).toEqual(["RevokeToken", { ClientId: "client-abc", Token: "refresh-1" }]);
    expect(localStorage.getItem("tm:session")).toBeNull();
  });

  it("still signs out when revoking fails", async () => {
    await boot();
    await auth.loadConfig();
    await auth.signIn("alice", "pw");
    fetchMock.mockRejectedValueOnce(new TypeError("offline"));
    await expect(auth.signOut()).resolves.toBeUndefined();
    expect(auth.isSignedIn()).toBe(false);
  });

  it("expireSession drops the session without calling the server", async () => {
    await boot();
    await auth.loadConfig();
    await auth.signIn("alice", "pw");
    const before = calls().length;
    auth.expireSession();
    expect(auth.isSignedIn()).toBe(false);
    expect(calls()).toHaveLength(before);
  });

  it("follows a sign-out that happened in another tab", async () => {
    await boot();
    await auth.loadConfig();
    await auth.signIn("alice", "pw");
    const listener = vi.fn();
    auth.subscribe(listener);
    localStorage.removeItem("tm:session");
    window.dispatchEvent(new StorageEvent("storage", { key: "tm:session" }));
    expect(auth.isSignedIn()).toBe(false);
    expect(listener).toHaveBeenCalled();
  });
});
