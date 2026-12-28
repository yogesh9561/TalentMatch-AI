import { LibraryBig, LogOut, Menu, Plus, ScanSearch, SlidersHorizontal, UserPlus, Users } from "lucide-react";
import { CloudnautLogo, FULL_NAME, ProductName } from "./Brand";
import { AnimatePresence, motion, useMotionValueEvent, useScroll, useSpring } from "motion/react";
import { useState } from "react";
import { EASE, cn } from "../lib/format";
import { useAuth } from "./AuthGate";
import AppDrawer from "./AppDrawer";

export type View = "screen" | "ta" | "roles" | "candidates" | "settings";

interface Props {
  view: View;
  onNavigate: (v: View) => void;
  roleCount: number;
  showNew: boolean;
  onNew: () => void;
}

const NAV: [View, string, typeof ScanSearch][] = [
  ["screen", "Screen", ScanSearch],
  ["ta", "TA Candidates", UserPlus],
  ["candidates", "Candidates", Users],
  ["roles", "Job roles", LibraryBig],
  ["settings", "AI rules", SlidersHorizontal],
];

export default function Header({ view, onNavigate, roleCount, showNew, onNew }: Props) {
  const auth = useAuth();
  const { scrollY, scrollYProgress } = useScroll();
  const progress = useSpring(scrollYProgress, { stiffness: 140, damping: 28, mass: 0.4 });
  const [scrolled, setScrolled] = useState(false);
  const [drawer, setDrawer] = useState(false);
  useMotionValueEvent(scrollY, "change", (y) => setScrolled(y > 12));

  return (
    <>
      <motion.div
        aria-hidden
        style={{ scaleX: progress }}
        className="fixed inset-x-0 top-0 z-50 h-0.5 origin-left bg-gradient-to-r from-violet-600 via-indigo-500 to-sky-400"
      />
      <motion.header
        initial={{ opacity: 0, y: -16 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.6, ease: EASE }}
        className={cn(
          "sticky top-0 z-40 backdrop-blur-md transition-[background-color,box-shadow] duration-300",
          scrolled && "bg-canvas/60 shadow-[0_1px_0_rgb(18_16_31/0.05)]",
        )}
      >
      <div className="mx-auto flex max-w-6xl items-center justify-between gap-3 px-4 py-4 sm:px-6">
        <button
          type="button"
          onClick={() => setDrawer(true)}
          aria-label="Open app menu"
          aria-haspopup="dialog"
          className="glass grid size-10 shrink-0 place-items-center rounded-full text-slate-700 transition hover:text-violet-700 focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-violet-500/20"
        >
          <Menu className="size-5" aria-hidden />
        </button>
        <button
          type="button"
          onClick={() => onNavigate("screen")}
          className="group flex items-center gap-3 rounded-xl pr-2"
          aria-label={`${FULL_NAME} home`}
        >
          <motion.span
            whileHover={{ scale: 1.04 }}
            transition={{ type: "spring", stiffness: 400, damping: 15 }}
            className="flex"
          >
            <CloudnautLogo size="sm" />
          </motion.span>
          <span className="hidden h-7 w-px bg-slate-300/80 md:block" aria-hidden />
          <ProductName className="hidden whitespace-nowrap text-lg md:inline" />
        </button>

        <nav aria-label="Main" className="glass flex rounded-full p-1 text-sm font-medium">
          {NAV.map(([key, label, Icon]) => {
            const active = view === key;
            return (
              <button
                key={key}
                type="button"
                aria-current={active ? "page" : undefined}
                onClick={() => onNavigate(key)}
                className={cn(
                  "relative flex items-center gap-1.5 rounded-full px-3.5 py-1.5 transition-colors",
                  active ? "text-white" : "text-slate-600 hover:text-ink",
                )}
              >
                {active && (
                  <motion.span
                    layoutId="nav-pill"
                    className="absolute inset-0 -z-10 rounded-full bg-ink shadow-md"
                    transition={{ type: "spring", stiffness: 500, damping: 35 }}
                  />
                )}
                <Icon className="size-4" aria-hidden />
                {label}
                {key === "roles" && roleCount > 0 && (
                  <span
                    className={cn(
                      "rounded-full px-1.5 text-[10px] font-bold tabular-nums",
                      active ? "bg-white/20 text-white" : "bg-violet-100 text-violet-700",
                    )}
                  >
                    {roleCount}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        <div className="flex items-center gap-2">
          <AnimatePresence>
            {showNew && (
              <motion.button
                type="button"
                onClick={onNew}
                initial={{ opacity: 0, scale: 0.9 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0, scale: 0.9 }}
                className="btn-primary whitespace-nowrap !px-3.5 !py-2"
                aria-label="New screening"
              >
                <Plus className="size-4" aria-hidden /> <span className="hidden sm:inline">New screening</span>
              </motion.button>
            )}
          </AnimatePresence>
          {auth.enabled && auth.user && (
            <div className="glass flex items-center gap-1 rounded-full py-1 pl-3 pr-1 text-sm">
              <span className="hidden max-w-32 truncate font-medium text-slate-700 md:inline" title={auth.user}>
                {auth.user}
              </span>
              <button
                type="button"
                onClick={auth.signOut}
                aria-label={`Sign out ${auth.user}`}
                title="Sign out"
                className="rounded-full p-2 text-slate-500 transition hover:bg-rose-50 hover:text-rose-600"
              >
                <LogOut className="size-4" aria-hidden />
              </button>
            </div>
          )}
        </div>
      </div>
      </motion.header>
      <AppDrawer
        open={drawer}
        onClose={() => setDrawer(false)}
        view={view}
        onNavigate={onNavigate}
        onNew={onNew}
        roleCount={roleCount}
      />
    </>
  );
}
