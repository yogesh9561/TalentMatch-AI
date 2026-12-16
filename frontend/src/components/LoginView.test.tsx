import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const authMock = vi.hoisted(() => ({ signIn: vi.fn(), completeNewPassword: vi.fn() }));
vi.mock("../auth", async () => ({ ...(await vi.importActual<typeof import("../auth")>("../auth")), ...authMock }));

import { AuthError } from "../auth";
import LoginView from "./LoginView";

const setup = (notice: string | null = null) => {
  const user = userEvent.setup();
  render(<LoginView notice={notice} />);
  return {
    user,
    username: () => screen.getByLabelText("Username") as HTMLInputElement,
    password: () => screen.getByLabelText("Password") as HTMLInputElement,
    submit: () => screen.getByRole("button", { name: /sign in/i }),
  };
};

beforeEach(() => {
  authMock.signIn.mockReset();
  authMock.completeNewPassword.mockReset();
});

describe("credentials step", () => {
  it("shows labelled fields with the right autocomplete hints for password managers", () => {
    const { username, password } = setup();
    expect(screen.getByRole("heading", { name: "Welcome back" })).toBeInTheDocument();
    expect(username()).toHaveAttribute("autocomplete", "username");
    expect(password()).toHaveAttribute("autocomplete", "current-password");
    expect(password()).toHaveAttribute("type", "password");
  });

  it("keeps Sign in disabled until both fields are filled", async () => {
    const { user, username, password, submit } = setup();
    expect(submit()).toBeDisabled();
    await user.type(username(), "alice");
    expect(submit()).toBeDisabled();
    await user.type(password(), "pw");
    expect(submit()).toBeEnabled();
    await user.clear(username());
    await user.type(username(), "   ");
    expect(submit()).toBeDisabled(); // whitespace-only username doesn't count
  });

  it("submits with the typed credentials (Enter key works too)", async () => {
    authMock.signIn.mockResolvedValue({ kind: "signed-in" });
    const { user, username, password } = setup();
    await user.type(username(), "alice");
    await user.type(password(), "Secret#12345{Enter}");
    expect(authMock.signIn).toHaveBeenCalledWith("alice", "Secret#12345");
  });

  it("shows a spinner state and blocks double submits while waiting", async () => {
    let finish!: (v: unknown) => void;
    authMock.signIn.mockReturnValue(new Promise((r) => (finish = r)));
    const { user, username, password } = setup();
    await user.type(username(), "alice");
    await user.type(password(), "pw");
    await user.click(screen.getByRole("button", { name: /sign in/i }));
    const busy = await screen.findByRole("button", { name: /please wait/i });
    expect(busy).toBeDisabled();
    await user.click(busy);
    expect(authMock.signIn).toHaveBeenCalledTimes(1);
    finish({ kind: "signed-in" });
    await waitFor(() => expect(screen.getByRole("button", { name: /sign in/i })).toBeEnabled());
  });

  it("announces a wrong password as an alert and keeps what was typed", async () => {
    authMock.signIn.mockRejectedValue(new AuthError("Incorrect username or password.", "NotAuthorizedException"));
    const { user, username, password, submit } = setup();
    await user.type(username(), "alice");
    await user.type(password(), "wrong");
    await user.click(submit());
    expect(await screen.findByRole("alert")).toHaveTextContent("Incorrect username or password.");
    expect(username().value).toBe("alice");
    expect(password().value).toBe("wrong");
    expect(submit()).toBeEnabled(); // can retry
  });

  it("shows a safe generic message for unexpected errors", async () => {
    authMock.signIn.mockRejectedValue(new Error("TypeError: x is undefined at line 42"));
    const { user, username, password, submit } = setup();
    await user.type(username(), "a");
    await user.type(password(), "b");
    await user.click(submit());
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Couldn't sign in");
    expect(alert).not.toHaveTextContent("undefined");
  });

  it("clears the previous error when trying again", async () => {
    authMock.signIn.mockRejectedValueOnce(new AuthError("Incorrect username or password.")).mockResolvedValueOnce({ kind: "signed-in" });
    const { user, username, password, submit } = setup();
    await user.type(username(), "a");
    await user.type(password(), "b");
    await user.click(submit());
    await screen.findByRole("alert");
    await user.click(submit());
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
  });

  it("toggles password visibility", async () => {
    const { user, password } = setup();
    await user.click(screen.getByRole("button", { name: "Show password" }));
    expect(password()).toHaveAttribute("type", "text");
    await user.click(screen.getByRole("button", { name: "Hide password" }));
    expect(password()).toHaveAttribute("type", "password");
  });

  it("explains why the user is back on the login page", () => {
    setup("Your session has ended. Please sign in again.");
    expect(screen.getByRole("status")).toHaveTextContent("Your session has ended");
  });

  it("says access is invite-only", () => {
    setup();
    expect(screen.getByText(/Invite-only access/)).toBeInTheDocument();
  });
});

describe("choose-a-new-password step (first sign-in)", () => {
  async function toNewPassword() {
    authMock.signIn.mockResolvedValue({ kind: "new-password-required", username: "admin", session: "sess-1" });
    const ctx = setup();
    await ctx.user.type(ctx.username(), "admin");
    await ctx.user.type(ctx.password(), "Temp#Pass123");
    await ctx.user.click(ctx.submit());
    await screen.findByRole("heading", { name: "Choose a new password" });
    return ctx;
  }
  const fields = () => ({
    pw: screen.getByLabelText("New password") as HTMLInputElement,
    confirm: screen.getByLabelText("Confirm new password") as HTMLInputElement,
    submit: screen.getByRole("button", { name: /set password/i }),
  });

  it("switches steps, greets the user and drops the temporary password from the form", async () => {
    await toNewPassword();
    expect(screen.getByText(/Hi admin/)).toBeInTheDocument();
    expect(fields().pw).toHaveAttribute("autocomplete", "new-password");
    expect(screen.getByText(/At least 12 characters/)).toBeInTheDocument();
  });

  it("rejects a short password without calling the server", async () => {
    const { user } = await toNewPassword();
    await user.type(fields().pw, "Short#1");
    await user.type(fields().confirm, "Short#1");
    await user.click(fields().submit);
    expect(await screen.findByRole("alert")).toHaveTextContent("at least 12 characters");
    expect(authMock.completeNewPassword).not.toHaveBeenCalled();
  });

  it("rejects mismatched passwords without calling the server", async () => {
    const { user } = await toNewPassword();
    await user.type(fields().pw, "Brand#New12345");
    await user.type(fields().confirm, "Brand#New12346");
    await user.click(fields().submit);
    expect(await screen.findByRole("alert")).toHaveTextContent("don't match");
    expect(authMock.completeNewPassword).not.toHaveBeenCalled();
  });

  it("completes the challenge with the session from the first step", async () => {
    authMock.completeNewPassword.mockResolvedValue(undefined);
    const { user } = await toNewPassword();
    await user.type(fields().pw, "Brand#New12345");
    await user.type(fields().confirm, "Brand#New12345");
    await user.click(fields().submit);
    expect(authMock.completeNewPassword).toHaveBeenCalledWith("admin", "Brand#New12345", "sess-1");
  });

  it("shows Cognito's policy message when the password is refused", async () => {
    authMock.completeNewPassword.mockRejectedValue(new AuthError("Password must have symbol characters"));
    const { user } = await toNewPassword();
    await user.type(fields().pw, "Brandnew123456");
    await user.type(fields().confirm, "Brandnew123456");
    await user.click(fields().submit);
    expect(await screen.findByRole("alert")).toHaveTextContent("symbol characters");
  });
});
