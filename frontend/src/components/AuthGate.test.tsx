import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  signedIn: false,
  user: null as string | null,
  listeners: new Set<() => void>(),
  loadConfig: vi.fn(),
  signOut: vi.fn(),
}));

vi.mock("../auth", () => ({
  loadConfig: state.loadConfig,
  signOut: state.signOut,
  subscribe: (l: () => void) => (state.listeners.add(l), () => state.listeners.delete(l)),
  isSignedIn: () => state.signedIn,
  currentUser: () => state.user,
  signIn: vi.fn(),
  completeNewPassword: vi.fn(),
  AuthError: class extends Error {},
}));

import AuthGate, { useAuth } from "./AuthGate";

const setSession = (signedIn: boolean, user: string | null = null) => {
  state.signedIn = signedIn;
  state.user = user;
  act(() => state.listeners.forEach((l) => l()));
};

function Probe() {
  const a = useAuth();
  return (
    <div>
      <p>app for {a.user ?? "nobody"}</p>
      <p>{a.enabled ? "auth on" : "auth off"}</p>
      <button onClick={a.signOut}>logout</button>
    </div>
  );
}

beforeEach(() => {
  state.signedIn = false;
  state.user = null;
  state.listeners.clear();
  state.loadConfig.mockReset();
  state.signOut.mockReset();
});

describe("AuthGate", () => {
  it("shows a loading indicator while the config loads", () => {
    state.loadConfig.mockReturnValue(new Promise(() => {}));
    render(<AuthGate><Probe /></AuthGate>);
    expect(screen.getByRole("status", { name: "Loading" })).toBeInTheDocument();
    expect(screen.queryByText(/app for/)).not.toBeInTheDocument();
  });

  it("renders the app straight away when sign-in is off (local development)", async () => {
    state.loadConfig.mockResolvedValue(null);
    render(<AuthGate><Probe /></AuthGate>);
    expect(await screen.findByText("app for nobody")).toBeInTheDocument();
    expect(screen.getByText("auth off")).toBeInTheDocument();
  });

  it("shows the login page instead of the app when sign-in is on and nobody is signed in", async () => {
    state.loadConfig.mockResolvedValue({ region: "r", client_id: "c" });
    render(<AuthGate><Probe /></AuthGate>);
    expect(await screen.findByRole("heading", { name: "Welcome back" })).toBeInTheDocument();
    expect(screen.queryByText(/app for/)).not.toBeInTheDocument(); // protected content is never rendered
  });

  it("renders the app for a signed-in user and exposes the user name", async () => {
    state.signedIn = true;
    state.user = "alice";
    state.loadConfig.mockResolvedValue({ region: "r", client_id: "c" });
    render(<AuthGate><Probe /></AuthGate>);
    expect(await screen.findByText("app for alice")).toBeInTheDocument();
    expect(screen.getByText("auth on")).toBeInTheDocument();
  });

  it("swaps to the app right after sign-in and back to login after sign-out", async () => {
    state.loadConfig.mockResolvedValue({ region: "r", client_id: "c" });
    render(<AuthGate><Probe /></AuthGate>);
    await screen.findByRole("heading", { name: "Welcome back" });
    setSession(true, "alice");
    expect(await screen.findByText("app for alice")).toBeInTheDocument();
    setSession(false);
    expect(await screen.findByRole("heading", { name: "Welcome back" })).toBeInTheDocument();
  });

  it("tells the user when the session ended on its own, but not after a deliberate sign-out", async () => {
    state.signedIn = true;
    state.user = "alice";
    state.loadConfig.mockResolvedValue({ region: "r", client_id: "c" });
    const user = userEvent.setup();
    const { unmount } = render(<AuthGate><Probe /></AuthGate>);
    await screen.findByText("app for alice");
    setSession(false); // e.g. refresh token revoked
    expect(await screen.findByRole("status")).toHaveTextContent("session has ended");
    unmount();

    state.signedIn = true;
    state.user = "alice";
    render(<AuthGate><Probe /></AuthGate>);
    await screen.findByText("app for alice");
    state.signOut.mockImplementation(() => setSession(false));
    await user.click(screen.getByRole("button", { name: "logout" }));
    await screen.findByRole("heading", { name: "Welcome back" });
    expect(screen.queryByText(/session has ended/)).not.toBeInTheDocument();
  });

  it("offers a retry when the config can't be loaded", async () => {
    state.loadConfig.mockRejectedValueOnce(new Error("Can't reach the TalentMatch service.")).mockResolvedValueOnce(null);
    const user = userEvent.setup();
    render(<AuthGate><Probe /></AuthGate>);
    expect(await screen.findByRole("alert")).toHaveTextContent("Can't reach the TalentMatch service.");
    await user.click(screen.getByRole("button", { name: /try again/i }));
    expect(await screen.findByText("app for nobody")).toBeInTheDocument();
    expect(state.loadConfig).toHaveBeenCalledTimes(2);
  });
});
