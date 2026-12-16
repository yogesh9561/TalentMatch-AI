import { Briefcase, Check, ChevronDown, Plus, Search, Settings2 } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { EASE, cn, seniority, timeAgo } from "../lib/format";
import type { JobRole } from "../types";

interface Props {
  roles: JobRole[];
  loading: boolean;
  value: string | null;
  onChange: (id: string) => void;
  onCreate: () => void;
  onManage: () => void;
}

/** Searchable dropdown of saved job roles (ARIA combobox + listbox). */
export default function RolePicker({ roles, loading, value, onChange, onCreate, onManage }: Props) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const listId = useId();
  const selected = roles.find((r) => r.id === value) ?? null;

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return roles;
    return roles.filter((r) =>
      [r.title, r.department, r.profile.seniority, ...r.profile.required_skills].join(" ").toLowerCase().includes(q),
    );
  }, [roles, query]);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setActive(Math.max(0, roles.findIndex((r) => r.id === value)));
    const t = window.setTimeout(() => search.current?.focus(), 30);
    const onDown = (e: MouseEvent) => !root.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener("mousedown", onDown);
    return () => {
      window.clearTimeout(t);
      document.removeEventListener("mousedown", onDown);
    };
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => setActive(0), [query]);

  const choose = (r: JobRole) => {
    onChange(r.id);
    setOpen(false);
  };

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive((a) => Math.min(a + 1, filtered.length - 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((a) => Math.max(a - 1, 0));
    } else if (e.key === "Enter" && filtered[active]) {
      e.preventDefault();
      choose(filtered[active]);
    } else if (e.key === "Escape") {
      e.stopPropagation();
      setOpen(false);
    }
  };

  if (loading) {
    return (
      <div className="relative h-[72px] overflow-hidden rounded-2xl border border-slate-200 bg-white/70" aria-busy="true">
        <span className="shimmer absolute inset-0" />
      </div>
    );
  }

  return (
    <div ref={root} className="relative">
      <button
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={listId}
        onClick={() => setOpen((o) => !o)}
        className={cn(
          "flex w-full items-center gap-3 rounded-2xl border bg-white p-3 text-left transition",
          open ? "border-violet-400 ring-4 ring-violet-500/10" : "border-slate-200 hover:border-violet-300",
        )}
      >
        <span
          className={cn(
            "grid size-11 shrink-0 place-items-center rounded-xl transition-colors",
            selected ? "bg-gradient-to-br from-violet-600 to-indigo-600 text-white" : "bg-slate-100 text-slate-400",
          )}
        >
          <Briefcase className="size-5" aria-hidden />
        </span>
        <span className="min-w-0 flex-1">
          {selected ? (
            <>
              <span className="block truncate font-semibold">{selected.title}</span>
              <span className="block truncate text-xs text-slate-500">
                {[selected.department, seniority(selected.profile.seniority)].filter(Boolean).join(" · ")}
              </span>
            </>
          ) : (
            <>
              <span className="block font-medium text-slate-500">Choose a saved job role</span>
              <span className="block text-xs text-slate-400">
                {roles.length} {roles.length === 1 ? "role" : "roles"} available
              </span>
            </>
          )}
        </span>
        <ChevronDown className={cn("size-5 shrink-0 text-slate-400 transition-transform", open && "rotate-180")} aria-hidden />
      </button>

      <AnimatePresence>
        {open && (
          <motion.div
            initial={{ opacity: 0, y: -6, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -6, scale: 0.98, transition: { duration: 0.12 } }}
            transition={{ duration: 0.2, ease: EASE }}
            className="absolute inset-x-0 z-30 mt-2 origin-top overflow-hidden rounded-2xl border border-slate-200/80 bg-white shadow-2xl shadow-slate-900/15"
          >
            <div className="relative border-b border-slate-100 p-2">
              <Search className="pointer-events-none absolute left-5 top-1/2 size-4 -translate-y-1/2 text-slate-400" aria-hidden />
              <input
                ref={search}
                role="combobox"
                aria-expanded="true"
                aria-controls={listId}
                aria-activedescendant={filtered[active] ? `${listId}-${filtered[active].id}` : undefined}
                aria-label="Search job roles"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={onKey}
                placeholder="Search by title, team or skill…"
                className="w-full rounded-xl bg-slate-50 py-2 pl-9 pr-3 text-sm placeholder:text-slate-400 focus:bg-white focus:outline-none focus:ring-2 focus:ring-violet-500/20"
              />
            </div>
            <ul id={listId} role="listbox" aria-label="Job roles" className="scrollbar-thin max-h-72 overflow-y-auto p-1.5">
              {filtered.map((r, i) => {
                const isSel = r.id === value;
                return (
                  <li
                    key={r.id}
                    id={`${listId}-${r.id}`}
                    role="option"
                    aria-selected={isSel}
                    onMouseEnter={() => setActive(i)}
                    onClick={() => choose(r)}
                    className={cn(
                      "flex cursor-pointer items-start gap-3 rounded-xl p-2.5 transition-colors",
                      i === active ? "bg-violet-50" : "hover:bg-slate-50",
                    )}
                  >
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-2">
                        <span className="truncate text-sm font-semibold">{r.title}</span>
                        {r.department && (
                          <span className="shrink-0 rounded-md bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-600">
                            {r.department}
                          </span>
                        )}
                      </span>
                      <span className="mt-0.5 block truncate text-xs text-slate-500">
                        {r.profile.required_skills.slice(0, 5).join(" · ") || r.profile.summary}
                      </span>
                      <span className="mt-0.5 block text-[11px] text-slate-400">Updated {timeAgo(r.updated_at)}</span>
                    </span>
                    {isSel && <Check className="mt-0.5 size-4 shrink-0 text-violet-600" aria-hidden />}
                  </li>
                );
              })}
              {filtered.length === 0 && (
                <li className="px-3 py-6 text-center text-sm text-slate-500" role="presentation">
                  {roles.length ? "No roles match your search" : "No saved roles yet"}
                </li>
              )}
            </ul>
            <div className="flex items-center justify-between gap-2 border-t border-slate-100 bg-slate-50/70 p-2">
              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  onCreate();
                }}
                className="flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-sm font-medium text-violet-700 transition hover:bg-violet-100"
              >
                <Plus className="size-4" aria-hidden /> New role
              </button>
              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  onManage();
                }}
                className="flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-sm font-medium text-slate-600 transition hover:bg-slate-100"
              >
                <Settings2 className="size-4" aria-hidden /> Manage roles
              </button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
