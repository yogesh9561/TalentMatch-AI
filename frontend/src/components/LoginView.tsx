import { CircleAlert, Eye, EyeOff, Info, LoaderCircle, Lock, LogIn, ShieldCheck, User } from "lucide-react";
import { CloudnautLogo, ProductName } from "./Brand";
import { AnimatePresence, motion } from "motion/react";
import { useId, useState, type FormEvent, type ReactNode } from "react";
import { AuthError, completeNewPassword, signIn } from "../auth";
import { EASE, cn } from "../lib/format";

type Step = { kind: "credentials" } | { kind: "new-password"; username: string; session: string };

const MIN_PASSWORD = 12;

/** Username + password sign-in, plus the "choose a new password" step for first-time users. */
export default function LoginView({ notice }: { notice: string | null }) {
  const [step, setStep] = useState<Step>({ kind: "credentials" });
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [shake, setShake] = useState(0);

  const fail = (message: string) => {
    setError(message);
    setShake((n) => n + 1);
  };

  const submitCredentials = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await signIn(username, password);
      if (res.kind === "new-password-required") {
        setStep({ kind: "new-password", username: res.username, session: res.session });
        setPassword("");
        setShow(false);
      }
      // On success the auth store updates and AuthGate swaps this page for the app.
    } catch (err) {
      fail(err instanceof AuthError ? err.message : "Couldn't sign in. Please try again.");
    } finally {
      setBusy(false);
    }
  };

  const submitNewPassword = async (e: FormEvent) => {
    e.preventDefault();
    if (busy || step.kind !== "new-password") return;
    if (newPassword.length < MIN_PASSWORD) return fail(`Use at least ${MIN_PASSWORD} characters.`);
    if (newPassword !== confirm) return fail("The two passwords don't match.");
    setBusy(true);
    setError(null);
    try {
      await completeNewPassword(step.username, newPassword, step.session);
    } catch (err) {
      fail(err instanceof AuthError ? err.message : "Couldn't set the password. Please try again.");
    } finally {
      setBusy(false);
    }
  };

  const isNew = step.kind === "new-password";

  return (
    <motion.div
      initial={{ opacity: 0, y: 24, scale: 0.98 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      transition={{ duration: 0.7, ease: EASE }}
      className="w-full max-w-md"
    >
      <div className="mb-8 flex flex-col items-center text-center">
        <motion.span
          initial={{ scale: 0.8, y: -8, opacity: 0 }}
          animate={{ scale: 1, y: 0, opacity: 1 }}
          transition={{ type: "spring", stiffness: 260, damping: 18, delay: 0.1 }}
          className="flex"
        >
          <CloudnautLogo size="lg" />
        </motion.span>
        <motion.div
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.5, ease: EASE, delay: 0.25 }}
          className="mt-5 text-3xl"
        >
          <ProductName />
        </motion.div>
        <motion.p
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ duration: 0.5, delay: 0.4 }}
          className="mt-1.5 text-sm text-slate-500"
        >
          AI-powered resume screening and interview preparation
        </motion.p>
      </div>

      <motion.div
        key={shake}
        animate={shake ? { x: [0, -10, 9, -6, 4, 0] } : undefined}
        transition={{ duration: 0.45 }}
        className="glass rounded-3xl p-6 sm:p-8"
      >
        <AnimatePresence mode="wait" initial={false}>
          <motion.div
            key={step.kind}
            initial={{ opacity: 0, x: isNew ? 24 : -24 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: isNew ? -24 : 24 }}
            transition={{ duration: 0.3, ease: EASE }}
          >
            <h1 className="font-display text-2xl font-semibold tracking-tight">
              {isNew ? "Choose a new password" : "Welcome back"}
            </h1>
            <p className="mt-1 text-sm text-slate-500">
              {isNew
                ? `Hi ${step.username}, replace your temporary password to finish setting up your account.`
                : "Sign in to screen candidates and manage your job roles."}
            </p>

            <AnimatePresence initial={false}>
              {(error || notice) && (
                <motion.div
                  key={error ?? notice}
                  initial={{ opacity: 0, height: 0 }}
                  animate={{ opacity: 1, height: "auto" }}
                  exit={{ opacity: 0, height: 0 }}
                  transition={{ duration: 0.25, ease: EASE }}
                  className="overflow-hidden"
                >
                  <p
                    role={error ? "alert" : "status"}
                    className={cn(
                      "mt-5 flex items-start gap-2 rounded-xl px-3 py-2.5 text-sm",
                      error ? "bg-rose-50 text-rose-700" : "bg-violet-50 text-violet-700",
                    )}
                  >
                    {error ? (
                      <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
                    ) : (
                      <Info className="mt-0.5 size-4 shrink-0" aria-hidden />
                    )}
                    {error ?? notice}
                  </p>
                </motion.div>
              )}
            </AnimatePresence>

            {isNew ? (
              <form onSubmit={submitNewPassword} className="mt-6 space-y-4" noValidate>
                <PasswordField
                  label="New password"
                  value={newPassword}
                  onChange={setNewPassword}
                  show={show}
                  onToggle={() => setShow((s) => !s)}
                  autoComplete="new-password"
                  hint={`At least ${MIN_PASSWORD} characters with upper and lower case letters, a number and a symbol.`}
                  autoFocus
                />
                <PasswordField
                  label="Confirm new password"
                  value={confirm}
                  onChange={setConfirm}
                  show={show}
                  autoComplete="new-password"
                />
                <Submit busy={busy} label="Set password and continue" />
              </form>
            ) : (
              <form onSubmit={submitCredentials} className="mt-6 space-y-4">
                <Field label="Username" icon={<User className="size-4" aria-hidden />}>
                  {(id) => (
                  <input
                    id={id}
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    type="text"
                    name="username"
                    autoComplete="username"
                    autoCapitalize="none"
                    autoCorrect="off"
                    spellCheck={false}
                    autoFocus
                    required
                    className={INPUT}
                  />
                  )}
                </Field>
                <PasswordField
                  label="Password"
                  value={password}
                  onChange={setPassword}
                  show={show}
                  onToggle={() => setShow((s) => !s)}
                  autoComplete="current-password"
                />
                <Submit busy={busy} disabled={!username.trim() || !password} label="Sign in" />
              </form>
            )}
          </motion.div>
        </AnimatePresence>
      </motion.div>

      <p className="mt-6 flex items-center justify-center gap-1.5 text-center text-xs text-slate-500">
        <ShieldCheck className="size-3.5 text-emerald-600" aria-hidden />
        Invite-only access. Ask your administrator for an account.
      </p>
    </motion.div>
  );
}

const INPUT =
  "w-full rounded-xl border border-slate-200 bg-white/90 py-2.5 pl-10 pr-3 text-sm transition placeholder:text-slate-400 focus:border-violet-400 focus:outline-none focus:ring-4 focus:ring-violet-500/10";

/** Label + icon + input wrapper. `children` receives the id to put on the <input> so the label is linked. */
function Field({ label, icon, children, hint, trailing }: {
  label: string;
  icon: ReactNode;
  children: (id: string) => ReactNode;
  hint?: string;
  trailing?: ReactNode;
}) {
  const id = useId();
  return (
    <div>
      <label htmlFor={id} className="mb-1.5 block text-xs font-semibold text-slate-600">
        {label}
      </label>
      <div className="relative">
        <span className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400">{icon}</span>
        {children(id)}
        {trailing}
      </div>
      {hint && <p className="mt-1.5 text-xs text-slate-500">{hint}</p>}
    </div>
  );
}

function PasswordField({ label, value, onChange, show, onToggle, autoComplete, hint, autoFocus }: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  show: boolean;
  onToggle?: () => void;
  autoComplete: string;
  hint?: string;
  autoFocus?: boolean;
}) {
  return (
    <Field
      label={label}
      hint={hint}
      icon={<Lock className="size-4" aria-hidden />}
      trailing={
        onToggle && (
          <button
            type="button"
            onClick={onToggle}
            aria-label={show ? "Hide password" : "Show password"}
            aria-pressed={show}
            className="absolute right-2 top-1/2 -translate-y-1/2 rounded-full p-1.5 text-slate-400 transition hover:bg-slate-100 hover:text-slate-700"
          >
            {show ? <EyeOff className="size-4" aria-hidden /> : <Eye className="size-4" aria-hidden />}
          </button>
        )
      }
    >
      {(id) => (
        <input
          id={id}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          type={show ? "text" : "password"}
          name={autoComplete === "current-password" ? "password" : "new-password"}
          autoComplete={autoComplete}
          autoFocus={autoFocus}
          required
          className={cn(INPUT, onToggle && "pr-11")}
        />
      )}
    </Field>
  );
}

function Submit({ busy, label, disabled }: { busy: boolean; label: string; disabled?: boolean }) {
  return (
    <motion.button
      type="submit"
      disabled={busy || disabled}
      whileHover={!busy && !disabled ? { scale: 1.02 } : undefined}
      whileTap={!busy && !disabled ? { scale: 0.98 } : undefined}
      className="btn-primary mt-2 w-full !py-3"
    >
      {busy ? (
        <>
          <LoaderCircle className="size-4 animate-spin" aria-hidden /> Please wait…
        </>
      ) : (
        <>
          <LogIn className="size-4" aria-hidden /> {label}
        </>
      )}
    </motion.button>
  );
}
