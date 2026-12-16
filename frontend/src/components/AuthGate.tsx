import { RefreshCw, Sparkles } from "lucide-react";
import { motion } from "motion/react";
import { createContext, useCallback, useContext, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import * as auth from "../auth";
import Background from "./Background";
import LoginView from "./LoginView";

interface AuthContextValue {
  /** False when the server runs without Cognito (local development). */
  enabled: boolean;
  user: string | null;
  signOut: () => void;
}

const AuthContext = createContext<AuthContextValue>({ enabled: false, user: null, signOut: () => {} });
// eslint-disable-next-line react-refresh/only-export-components
export const useAuth = () => useContext(AuthContext);

type Boot = { phase: "loading" } | { phase: "failed"; message: string } | { phase: "ready"; enabled: boolean };

/** Shows the login page until the user is signed in, then renders the app. */
export default function AuthGate({ children }: { children: ReactNode }) {
  const [boot, setBoot] = useState<Boot>({ phase: "loading" });
  const signedIn = useSyncExternalStore(auth.subscribe, auth.isSignedIn);
  const user = useSyncExternalStore(auth.subscribe, auth.currentUser);
  const manualSignOut = useRef(false);
  const wasSignedIn = useRef(false);
  const [notice, setNotice] = useState<string | null>(null);

  const start = useCallback(() => {
    setBoot({ phase: "loading" });
    auth
      .loadConfig()
      .then((cfg) => setBoot({ phase: "ready", enabled: cfg !== null }))
      .catch((e: Error) => setBoot({ phase: "failed", message: e.message }));
  }, []);
  useEffect(start, [start]);

  // Tell the user why they landed back on the login page.
  useEffect(() => {
    if (wasSignedIn.current && !signedIn && !manualSignOut.current) {
      setNotice("Your session has ended. Please sign in again.");
    }
    if (signedIn) setNotice(null);
    wasSignedIn.current = signedIn;
    manualSignOut.current = false;
  }, [signedIn]);

  const signOut = useCallback(() => {
    manualSignOut.current = true;
    void auth.signOut();
  }, []);

  if (boot.phase === "loading") {
    return (
      <Shell>
        <motion.div
          initial={{ opacity: 0, scale: 0.9 }}
          animate={{ opacity: 1, scale: 1 }}
          className="grid size-14 place-items-center rounded-2xl bg-gradient-to-br from-violet-600 via-indigo-600 to-sky-500 text-white shadow-lg shadow-violet-600/30"
          role="status"
          aria-label="Loading"
        >
          <Sparkles className="size-6 animate-pulse" aria-hidden />
        </motion.div>
      </Shell>
    );
  }

  if (boot.phase === "failed") {
    return (
      <Shell>
        <div role="alert" className="glass max-w-sm rounded-3xl p-8 text-center">
          <h1 className="font-display text-xl font-semibold">Can't connect</h1>
          <p className="mt-2 text-sm text-slate-600">{boot.message}</p>
          <button type="button" onClick={start} className="btn-primary mt-5">
            <RefreshCw className="size-4" aria-hidden /> Try again
          </button>
        </div>
      </Shell>
    );
  }

  if (boot.enabled && !signedIn) {
    return (
      <Shell>
        <LoginView notice={notice} />
      </Shell>
    );
  }

  return <AuthContext.Provider value={{ enabled: boot.enabled, user, signOut }}>{children}</AuthContext.Provider>;
}

function Shell({ children }: { children: ReactNode }) {
  return (
    <>
      <Background />
      <main className="grid min-h-dvh place-items-center px-4 py-10">{children}</main>
    </>
  );
}
