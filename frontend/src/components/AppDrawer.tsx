import {
  Bot,
  GitCompareArrows,
  LibraryBig,
  LogOut,
  Plus,
  ScanSearch,
  SlidersHorizontal,
  UserPlus,
  Users,
  X,
  type LucideIcon,
} from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useRef } from "react";
import { cn } from "../lib/format";
import { CloudnautLogo, ProductName } from "./Brand";
import { useAuth } from "./AuthGate";
import type { View } from "./Header";

/** Event the chat assistant listens for, so any component can open it. */
export const OPEN_CHAT_EVENT = "tm:open-chat";

interface Props {
  open: boolean;
  onClose: () => void;
  view: View;
  onNavigate: (v: View) => void;
  onNew: () => void;
  roleCount: number;
}

interface Item {
  label: string;
  hint: string;
  Icon: LucideIcon;
  active?: boolean;
  badge?: number;
  onClick: () => void;
}

/** Left-hand app drawer with every feature action. Esc, the backdrop or the close button dismiss it. */
export default function AppDrawer({ open, onClose, view, onNavigate, onNew, roleCount }: Props) {
  const auth = useAuth();
  const panel = useRef<HTMLElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    if (!open) return;
    const prevFocus = document.activeElement as HTMLElement | null;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const t = window.setTimeout(() => panel.current?.querySelector<HTMLElement>("[data-autofocus]")?.focus(), 50);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        closeRef.current();
      } else if (e.key === "Tab" && panel.current) {
        const els = panel.current.querySelectorAll<HTMLElement>("button:not([disabled])");
        if (!els.length) return;
        const first = els[0];
        const last = els[els.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      window.clearTimeout(t);
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = prevOverflow;
      prevFocus?.focus?.();
    };
  }, [open]);

  const go = (fn: () => void) => () => {
    onClose();
    fn();
  };

  const actions: Item[] = [
    { label: "New screening", hint: "Upload resumes against a job", Icon: Plus, onClick: go(onNew) },
    { label: "Candidate assistant", hint: "Ask questions about screened candidates", Icon: Bot, onClick: go(() => window.dispatchEvent(new Event(OPEN_CHAT_EVENT))) },
  ];

  const pages: Item[] = [
    { label: "Screen", hint: "Run and review a screening", Icon: ScanSearch, active: view === "screen", onClick: go(() => onNavigate("screen")) },
    { label: "TA Candidates", hint: "Candidate records for Talent Acquisition", Icon: UserPlus, active: view === "ta", onClick: go(() => onNavigate("ta")) },
    { label: "Candidates", hint: "Every screened candidate", Icon: Users, active: view === "candidates", onClick: go(() => onNavigate("candidates")) },
    { label: "Compare candidates", hint: "Tick 2 to 5 candidates, then Compare", Icon: GitCompareArrows, onClick: go(() => onNavigate("candidates")) },
    { label: "Job roles", hint: "Saved job descriptions", Icon: LibraryBig, active: view === "roles", badge: roleCount, onClick: go(() => onNavigate("roles")) },
    { label: "AI rules", hint: "Scoring and screening settings", Icon: SlidersHorizontal, active: view === "settings", onClick: go(() => onNavigate("settings")) },
  ];

  let first = true;
  const render = (it: Item) => {
    const autofocus = first;
    first = false;
    return (
      <li key={it.label}>
        <button
          type="button"
          onClick={it.onClick}
          data-autofocus={autofocus ? "" : undefined}
          aria-current={it.active ? "page" : undefined}
          className={cn(
            "flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-violet-500/20",
            it.active ? "bg-ink text-white shadow-md" : "text-slate-700 hover:bg-white",
          )}
        >
          <span className={cn("grid size-9 shrink-0 place-items-center rounded-lg", it.active ? "bg-white/15" : "bg-violet-100 text-violet-700")}>
            <it.Icon className="size-4.5" aria-hidden />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block text-sm font-semibold">{it.label}</span>
            <span className={cn("block truncate text-xs", it.active ? "text-white/70" : "text-slate-500")}>{it.hint}</span>
          </span>
          {!!it.badge && (
            <span className={cn("rounded-full px-1.5 text-[10px] font-bold tabular-nums", it.active ? "bg-white/20" : "bg-violet-100 text-violet-700")}>
              {it.badge}
            </span>
          )}
        </button>
      </li>
    );
  };

  return (
    <AnimatePresence>
      {open && (
        <div className="fixed inset-0 z-[60]" role="presentation">
          <motion.div
            className="absolute inset-0 bg-ink/35 backdrop-blur-sm"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={onClose}
          />
          <motion.aside
            ref={panel}
            role="dialog"
            aria-modal="true"
            aria-label="App menu"
            initial={{ x: "-100%" }}
            animate={{ x: 0 }}
            exit={{ x: "-100%" }}
            transition={{ type: "spring", stiffness: 380, damping: 36 }}
            className="absolute inset-y-0 left-0 flex w-[min(20rem,88vw)] flex-col bg-canvas shadow-2xl"
          >
            <div className="flex items-center justify-between gap-3 border-b border-slate-200/70 px-4 py-4">
              <div className="flex min-w-0 items-center gap-3">
                <CloudnautLogo size="sm" />
                <ProductName className="truncate text-base" />
              </div>
              <button
                type="button"
                onClick={onClose}
                aria-label="Close menu"
                className="rounded-full p-2 text-slate-500 transition hover:bg-white hover:text-slate-900"
              >
                <X className="size-5" />
              </button>
            </div>

            <div className="scrollbar-thin flex-1 space-y-5 overflow-y-auto px-3 py-4">
              <section aria-labelledby="drawer-actions">
                <h2 id="drawer-actions" className="px-3 pb-1.5 text-[11px] font-semibold uppercase tracking-widest text-slate-400">
                  Quick actions
                </h2>
                <ul className="space-y-1">{actions.map(render)}</ul>
              </section>
              <section aria-labelledby="drawer-pages">
                <h2 id="drawer-pages" className="px-3 pb-1.5 text-[11px] font-semibold uppercase tracking-widest text-slate-400">
                  Features
                </h2>
                <ul className="space-y-1">{pages.map(render)}</ul>
              </section>
            </div>

            {auth.enabled && auth.user && (
              <div className="flex items-center gap-2 border-t border-slate-200/70 px-4 py-3">
                <p className="min-w-0 flex-1 truncate text-sm font-medium text-slate-700" title={auth.user}>
                  {auth.user}
                </p>
                <button
                  type="button"
                  onClick={auth.signOut}
                  className="flex items-center gap-1.5 rounded-full px-3 py-1.5 text-sm text-slate-600 transition hover:bg-rose-50 hover:text-rose-600"
                >
                  <LogOut className="size-4" aria-hidden /> Sign out
                </button>
              </div>
            )}
          </motion.aside>
        </div>
      )}
    </AnimatePresence>
  );
}
