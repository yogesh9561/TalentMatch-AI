import { ArrowRight, Briefcase, Clock, LoaderCircle, Pencil, Plus, Search, Trash2, X } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useMemo, useState } from "react";
import { deleteRole } from "../api";
import { EASE, cn, seniority, timeAgo } from "../lib/format";
import type { JobRole } from "../types";
import Modal from "./Modal";
import { useToast } from "./Toast";

interface Props {
  roles: JobRole[];
  loading: boolean;
  onCreate: () => void;
  onEdit: (role: JobRole) => void;
  onScreen: (role: JobRole) => void;
  onDeleted: (id: string) => void;
}

export default function RolesView({ roles, loading, onCreate, onEdit, onScreen, onDeleted }: Props) {
  const notify = useToast();
  const [query, setQuery] = useState("");
  const [confirm, setConfirm] = useState<JobRole | null>(null);
  const [deleting, setDeleting] = useState(false);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return roles;
    return roles.filter((r) =>
      [r.title, r.department, r.profile.seniority, ...r.profile.required_skills].join(" ").toLowerCase().includes(q),
    );
  }, [roles, query]);

  const remove = async () => {
    if (!confirm) return;
    setDeleting(true);
    try {
      await deleteRole(confirm.id);
      onDeleted(confirm.id);
      notify({ kind: "success", title: "Role deleted", body: `${confirm.title} was removed.` });
      setConfirm(null);
    } catch (e) {
      notify({ kind: "error", title: "Couldn't delete role", body: (e as Error).message });
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="mx-auto max-w-6xl px-4 pb-24 pt-6 sm:px-6 sm:pt-10">
      <motion.div
        initial={{ opacity: 0, y: 16 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.5, ease: EASE }}
        className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between"
      >
        <div>
          <p className="text-xs font-semibold uppercase tracking-widest text-violet-600">Library</p>
          <h1 className="mt-1 font-display text-3xl font-semibold tracking-tight sm:text-4xl">Job roles</h1>
          <p className="mt-2 max-w-xl text-sm text-slate-600">
            Save each job description once. The JD Agent analyzes it up front, so screenings for that role start
            faster and score every batch against the same criteria.
          </p>
        </div>
        <button type="button" className="btn-primary shrink-0" onClick={onCreate}>
          <Plus className="size-4" aria-hidden /> New role
        </button>
      </motion.div>

      {roles.length > 0 && (
        <div className="relative mt-8 max-w-sm">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-slate-400" aria-hidden />
          <label htmlFor="role-search" className="sr-only">
            Search job roles
          </label>
          <input
            id="role-search"
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search roles…"
            className="w-full rounded-full border border-slate-200 bg-white/80 py-2 pl-9 pr-8 text-sm transition placeholder:text-slate-400 focus:border-violet-400 focus:outline-none focus:ring-4 focus:ring-violet-500/10 [&::-webkit-search-cancel-button]:hidden"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery("")}
              aria-label="Clear search"
              className="absolute right-2 top-1/2 -translate-y-1/2 rounded-full p-1 text-slate-400 hover:bg-slate-100"
            >
              <X className="size-3.5" />
            </button>
          )}
        </div>
      )}

      {loading ? (
        <div className="mt-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-3" aria-busy="true" aria-label="Loading roles">
          {[0, 1, 2].map((i) => (
            <div key={i} className="relative h-56 overflow-hidden rounded-3xl bg-white/60">
              <span className="shimmer absolute inset-0" />
            </div>
          ))}
        </div>
      ) : roles.length === 0 ? (
        <EmptyState onCreate={onCreate} />
      ) : (
        <motion.ul layout className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-3" aria-label="Saved job roles">
          <AnimatePresence mode="popLayout">
            {filtered.map((r, i) => (
              <motion.li
                key={r.id}
                layout
                initial={{ opacity: 0, y: 18, scale: 0.98 }}
                animate={{ opacity: 1, y: 0, scale: 1, transition: { duration: 0.45, ease: EASE, delay: i * 0.04 } }}
                exit={{ opacity: 0, scale: 0.95, transition: { duration: 0.18 } }}
                className="group glass flex flex-col rounded-3xl p-5 transition-shadow hover:shadow-[0_16px_48px_-16px_rgb(76_29_149/0.35)]"
              >
                <div className="flex items-start justify-between gap-3">
                  <span className="grid size-11 shrink-0 place-items-center rounded-2xl bg-gradient-to-br from-violet-600 to-indigo-600 text-white shadow-md shadow-violet-500/25 transition-transform group-hover:-rotate-6">
                    <Briefcase className="size-5" aria-hidden />
                  </span>
                  <div className="flex gap-1 opacity-100 transition sm:opacity-0 sm:group-focus-within:opacity-100 sm:group-hover:opacity-100">
                    <button
                      type="button"
                      onClick={() => onEdit(r)}
                      aria-label={`Edit ${r.title}`}
                      className="rounded-full p-2 text-slate-500 transition hover:bg-white hover:text-violet-700"
                    >
                      <Pencil className="size-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirm(r)}
                      aria-label={`Delete ${r.title}`}
                      className="rounded-full p-2 text-slate-500 transition hover:bg-rose-50 hover:text-rose-600"
                    >
                      <Trash2 className="size-4" />
                    </button>
                  </div>
                </div>

                <h2 className="mt-4 font-display text-lg font-semibold leading-snug tracking-tight">{r.title}</h2>
                <p className="mt-0.5 text-xs font-medium text-slate-500">
                  {[r.department, seniority(r.profile.seniority),
                    r.profile.min_years_experience ? `${r.profile.min_years_experience}+ yrs` : null]
                    .filter(Boolean)
                    .join(" · ")}
                </p>
                <p className="mt-3 line-clamp-2 text-sm leading-relaxed text-slate-600">{r.profile.summary}</p>

                <div className="mt-3 flex flex-wrap gap-1.5">
                  {r.profile.required_skills.slice(0, 5).map((s) => (
                    <span key={s} className="chip bg-white text-slate-700 ring-slate-200">
                      {s}
                    </span>
                  ))}
                  {r.profile.required_skills.length > 5 && (
                    <span className="chip bg-transparent text-slate-400 ring-0">+{r.profile.required_skills.length - 5}</span>
                  )}
                </div>

                <div className="mt-auto flex items-center justify-between gap-3 pt-5">
                  <span className="flex items-center gap-1.5 text-xs text-slate-400">
                    <Clock className="size-3.5" aria-hidden /> {timeAgo(r.updated_at)}
                  </span>
                  <button
                    type="button"
                    onClick={() => onScreen(r)}
                    className="group/btn inline-flex items-center gap-1.5 rounded-full bg-ink px-3.5 py-1.5 text-xs font-semibold text-white transition hover:bg-violet-950"
                  >
                    Screen candidates
                    <ArrowRight className="size-3.5 transition-transform group-hover/btn:translate-x-0.5" aria-hidden />
                  </button>
                </div>
              </motion.li>
            ))}
          </AnimatePresence>
        </motion.ul>
      )}

      {!loading && roles.length > 0 && filtered.length === 0 && (
        <p className="mt-10 text-center text-sm text-slate-500">No roles match “{query}”.</p>
      )}

      <Modal
        open={confirm !== null}
        onClose={() => setConfirm(null)}
        locked={deleting}
        size="sm"
        title="Delete this role?"
        description={confirm ? `“${confirm.title}” will be removed. Past screenings keep their results.` : undefined}
        footer={
          <>
            <button type="button" className="btn-ghost" onClick={() => setConfirm(null)} disabled={deleting}>
              Cancel
            </button>
            <button
              type="button"
              data-autofocus
              onClick={remove}
              disabled={deleting}
              className={cn("btn-primary !bg-rose-600 hover:!bg-rose-700 !shadow-rose-600/20")}
            >
              {deleting ? <LoaderCircle className="size-4 animate-spin" aria-hidden /> : <Trash2 className="size-4" aria-hidden />}
              Delete role
            </button>
          </>
        }
      >
        <p className="text-sm text-slate-600">This can't be undone.</p>
      </Modal>
    </div>
  );
}

function EmptyState({ onCreate }: { onCreate: () => void }) {
  return (
    <motion.div
      initial={{ opacity: 0, y: 16 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.5, ease: EASE, delay: 0.1 }}
      className="glass mx-auto mt-12 max-w-lg rounded-3xl p-10 text-center"
    >
      <div className="relative mx-auto size-20">
        {[0, 1, 2].map((i) => (
          <motion.span
            key={i}
            className="absolute inset-0 rounded-3xl bg-gradient-to-br from-violet-500 to-indigo-600 shadow-lg"
            style={{ opacity: 1 - i * 0.3 }}
            initial={{ rotate: 0, y: 0 }}
            animate={{ rotate: (i - 1) * 10, y: i * -4 }}
            transition={{ delay: 0.3 + i * 0.08, type: "spring", stiffness: 200, damping: 14 }}
          />
        ))}
        <Briefcase className="relative z-10 m-auto mt-6 size-8 text-white" aria-hidden />
      </div>
      <h2 className="mt-6 font-display text-xl font-semibold">No job roles yet</h2>
      <p className="mt-2 text-sm text-slate-600">
        Create your first role, then pick it from the dropdown whenever new resumes come in.
      </p>
      <button type="button" className="btn-primary mt-6" onClick={onCreate}>
        <Plus className="size-4" aria-hidden /> Create a job role
      </button>
    </motion.div>
  );
}
