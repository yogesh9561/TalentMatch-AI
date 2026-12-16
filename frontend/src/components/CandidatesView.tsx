import {
  BadgeCheck,
  Briefcase,
  CircleAlert,
  Download,
  FileText,
  Gauge,
  LoaderCircle,
  Mail,
  Phone,
  Search,
  Trash2,
  Users,
  X,
} from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { deleteCandidate, listCandidates, resumeUrl } from "../api";
import { EASE, RECOMMENDATIONS, REC_STYLE, cn, displayName, isScored } from "../lib/format";
import type { JobRole, LibraryCandidate, Recommendation, ScoredCandidate } from "../types";
import { useDownload } from "./useDownload";
import CandidateDrawer from "./CandidateDrawer";
import { Avatar } from "./CandidateRow";
import CompareBar, { CompareCheckbox, MAX_COMPARE, useCompareSelection } from "./CompareBar";
import CompareView, { type CompareItem } from "./CompareView";
import Modal from "./Modal";
import ScoreRing from "./ScoreRing";
import { useToast } from "./Toast";

type Sort = "newest" | "score" | "name";

const SORTS: [Sort, string][] = [
  ["newest", "Newest first"],
  ["score", "Highest score"],
  ["name", "Name A–Z"],
];

const fmtDate = (unix: number) =>
  new Date(unix * 1000).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

const rowKey = (r: LibraryCandidate) => `${r.job_id}:${r.candidate.id}`;
const canDelete = (r: LibraryCandidate) => r.candidate.status === "done" || r.candidate.status === "error";

const selectCls =
  "rounded-full border border-slate-200 bg-white/80 py-2 pl-3 pr-8 text-sm text-slate-700 transition focus:border-violet-400 focus:outline-none focus:ring-4 focus:ring-violet-500/10";

export default function CandidatesView({ roles }: { roles: JobRole[] }) {
  const notify = useToast();
  const [rows, setRows] = useState<LibraryCandidate[]>([]);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState("");
  const [debounced, setDebounced] = useState("");
  const [role, setRole] = useState("");
  const [rec, setRec] = useState<"" | Recommendation>("");
  const [sort, setSort] = useState<Sort>("newest");
  const [knownRoles, setKnownRoles] = useState<string[]>([]);
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<LibraryCandidate | null>(null);
  const [deleting, setDeleting] = useState(false);
  const filtersActive = Boolean(debounced || role || rec);
  const selection = useCompareSelection();
  const [comparing, setComparing] = useState<CompareItem[] | null>(null);

  useEffect(() => {
    const t = window.setTimeout(() => setDebounced(query.trim()), 250);
    return () => window.clearTimeout(t);
  }, [query]);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      try {
        const list = await listCandidates({ q: debounced, role }, signal);
        if (signal?.aborted) return;
        setRows(list);
        setKnownRoles((cur) => [...new Set([...cur, ...list.map((r) => r.role_title).filter(Boolean)])]);
      } catch (e) {
        if (signal?.aborted) return;
        notify({ kind: "error", title: "Couldn't load candidates", body: (e as Error).message });
      } finally {
        if (!signal?.aborted) {
          setLoading(false);
        }
      }
    },
    [debounced, role, notify],
  );

  useEffect(() => {
    const ctl = new AbortController();
    load(ctl.signal);
    return () => ctl.abort();
  }, [load]);

  const roleOptions = useMemo(
    () => [...new Set([...roles.map((r) => r.title), ...knownRoles])].sort((a, b) => a.localeCompare(b)),
    [roles, knownRoles],
  );

  const counts = useMemo(() => {
    const c: Record<"All" | Recommendation, number> = { All: rows.length, "Strong Shortlist": 0, Shortlist: 0, Maybe: 0, Reject: 0 };
    for (const r of rows) if (r.candidate.narrative) c[r.candidate.narrative.recommendation]++;
    return c;
  }, [rows]);

  const stats = useMemo(() => {
    const done = rows.filter((r) => isScored(r.candidate));
    const avg = done.length ? Math.round(done.reduce((a, r) => a + (r.candidate.match?.match_score ?? 0), 0) / done.length) : 0;
    return {
      candidates: rows.length,
      screenings: new Set(rows.map((r) => r.job_id)).size,
      shortlisted: counts["Strong Shortlist"] + counts.Shortlist,
      avg,
    };
  }, [rows, counts]);

  const visibleRows = useMemo(
    () => (rec ? rows.filter((r) => r.candidate.narrative?.recommendation === rec) : rows),
    [rows, rec],
  );

  const sorted = useMemo(() => {
    const list = [...visibleRows];
    if (sort === "score") list.sort((a, b) => (b.candidate.match?.match_score ?? -1) - (a.candidate.match?.match_score ?? -1));
    else if (sort === "name")
      list.sort((a, b) => displayName(a.candidate).localeCompare(displayName(b.candidate)));
    return list; // "newest" is the server order
  }, [visibleRows, sort]);

  const scored = useMemo(() => sorted.filter((r) => isScored(r.candidate)), [sorted]);
  // Remember every row seen so selections survive search/filter changes
  const seen = useRef(new Map<string, LibraryCandidate>());
  useEffect(() => {
    for (const r of rows) seen.current.set(rowKey(r), r);
  }, [rows]);

  const startCompare = () => {
    const byKey = seen.current;
    const items = selection.keys.flatMap((k) => {
      const r = byKey.get(k);
      return r && isScored(r.candidate) ? [{ key: k, candidate: r.candidate, roleTitle: r.role_title }] : [];
    });
    if (items.length >= 2) setComparing(items);
  };

  const openIdx = openKey ? scored.findIndex((r) => rowKey(r) === openKey) : -1;
  const openRow = openIdx >= 0 ? scored[openIdx] : null;
  const closeDrawer = useCallback(() => setOpenKey(null), []);
  const step = useCallback(
    (dir: -1 | 1) => {
      const next = scored[openIdx + dir];
      if (next) setOpenKey(rowKey(next));
    },
    [scored, openIdx],
  );

  const remove = async () => {
    if (!confirm) return;
    setDeleting(true);
    try {
      await deleteCandidate(confirm.job_id, confirm.candidate.id);
      setRows((rs) => rs.filter((r) => rowKey(r) !== rowKey(confirm)));
      seen.current.delete(rowKey(confirm));
      selection.prune(new Set(seen.current.keys()));
      notify({ kind: "success", title: "Candidate deleted", body: `${displayName(confirm.candidate)} and their resume were removed.` });
      setConfirm(null);
    } catch (e) {
      notify({ kind: "error", title: "Couldn't delete candidate", body: (e as Error).message });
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
      >
        <p className="text-xs font-semibold uppercase tracking-widest text-violet-600">Library</p>
        <h1 className="mt-1 font-display text-3xl font-semibold tracking-tight sm:text-4xl">Candidates</h1>
        <p className="mt-2 max-w-xl text-sm text-slate-600">
          Every screened candidate, with their scores, extracted details and original resume. Search by name, job role,
          skills, email or anything else.
        </p>
      </motion.div>

      {!loading && rows.length > 0 && (
        <dl className="mt-8 grid grid-cols-2 gap-3 sm:grid-cols-4">
          {(
            [
              ["Candidates", stats.candidates, Users],
              ["Screenings", stats.screenings, Briefcase],
              ["Shortlisted", stats.shortlisted, BadgeCheck],
              ["Average score", stats.avg, Gauge],
            ] as const
          ).map(([label, value, Icon]) => (
            <div key={label} className="glass flex items-center gap-3 rounded-2xl px-4 py-3">
              <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-violet-100 text-violet-700">
                <Icon className="size-4.5" aria-hidden />
              </span>
              <div>
                <dd className="font-display text-xl font-semibold leading-none tabular-nums">{value}</dd>
                <dt className="mt-1 text-xs text-slate-500">{label}</dt>
              </div>
            </div>
          ))}
        </dl>
      )}

      <div className="mt-6 flex flex-col gap-3">
        <div className="relative">
          <Search className="pointer-events-none absolute left-4 top-1/2 size-4 -translate-y-1/2 text-slate-400" aria-hidden />
          <label htmlFor="library-search" className="sr-only">
            Search candidates
          </label>
          <input
            id="library-search"
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search by name, job role, skill, email, company…"
            autoComplete="off"
            className="block w-full rounded-full border border-slate-200 bg-white/80 py-3 pl-11 pr-10 text-sm shadow-sm transition placeholder:text-slate-400 focus:border-violet-400 focus:outline-none focus:ring-4 focus:ring-violet-500/10 [&::-webkit-search-cancel-button]:hidden"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery("")}
              aria-label="Clear search"
              className="absolute right-3 top-1/2 -translate-y-1/2 rounded-full p-1 text-slate-400 transition hover:bg-slate-100 hover:text-slate-600"
            >
              <X className="size-4" />
            </button>
          )}
        </div>
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div role="radiogroup" aria-label="Filter by recommendation" className="scrollbar-thin -mx-1 flex gap-1 overflow-x-auto px-1 pb-1">
            {(["All", ...RECOMMENDATIONS] as const).map((f) => {
              const active = (f === "All" ? "" : f) === rec;
              return (
                <button
                  key={f}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  onClick={() => setRec(f === "All" ? "" : f)}
                  className={cn(
                    "relative flex shrink-0 items-center gap-1.5 rounded-full px-3.5 py-1.5 text-sm font-medium transition-colors",
                    active ? "text-white" : "text-slate-600 hover:bg-white/80",
                  )}
                >
                  {active && (
                    <motion.span
                      layoutId="library-rec-pill"
                      className="absolute inset-0 -z-10 rounded-full bg-ink shadow-md"
                      transition={{ type: "spring", stiffness: 500, damping: 35 }}
                    />
                  )}
                  {f !== "All" && <span className={cn("size-1.5 rounded-full", REC_STYLE[f].dot)} aria-hidden />}
                  {f}
                  <span className={cn("text-xs tabular-nums", active ? "text-white/60" : "text-slate-400")}>{counts[f]}</span>
                </button>
              );
            })}
          </div>
          <div className="flex gap-2">
            <label className="sr-only" htmlFor="filter-role">
              Job role
            </label>
            <select id="filter-role" value={role} onChange={(e) => setRole(e.target.value)} className={cn(selectCls, "min-w-0 flex-1 lg:flex-none")}>
              <option value="">All job roles</option>
              {roleOptions.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </select>
            <label className="sr-only" htmlFor="sort-by">
              Sort by
            </label>
            <select id="sort-by" value={sort} onChange={(e) => setSort(e.target.value as Sort)} className={cn(selectCls, "min-w-0 flex-1 lg:flex-none")}>
              {SORTS.map(([k, l]) => (
                <option key={k} value={k}>
                  {l}
                </option>
              ))}
            </select>
          </div>
        </div>
      </div>

      {filtersActive && !loading && (
        <p className="mt-3 flex items-center gap-2 text-sm text-slate-500" aria-live="polite">
          Showing {sorted.length} of {rows.length}
          <button
            type="button"
            onClick={() => {
              setQuery("");
              setRole("");
              setRec("");
            }}
            className="font-medium text-violet-700 hover:underline"
          >
            Clear filters
          </button>
        </p>
      )}

      {loading ? (
        <div className="mt-6 space-y-3" aria-busy="true" aria-label="Loading candidates">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="relative h-24 overflow-hidden rounded-2xl bg-white/60">
              <span className="shimmer absolute inset-0" />
            </div>
          ))}
        </div>
      ) : sorted.length === 0 ? (
        <div className="glass mx-auto mt-10 max-w-lg rounded-3xl p-10 text-center">
          <Users className="mx-auto size-10 text-violet-500" aria-hidden />
          <h2 className="mt-4 font-display text-xl font-semibold">
            {filtersActive ? "No candidates match" : "No candidates yet"}
          </h2>
          <p className="mt-2 text-sm text-slate-600">
            {filtersActive
              ? "Try a different search or clear the filters."
              : "Screen some resumes and every candidate will be saved here."}
          </p>
        </div>
      ) : (
        <ul className="mt-5 space-y-3" aria-label="Screened candidates">
          <AnimatePresence initial={false} mode="popLayout">
            {sorted.map((r) => (
              <Row
                key={rowKey(r)}
                row={r}
                onOpen={() => setOpenKey(rowKey(r))}
                onDelete={() => setConfirm(r)}
                selected={selection.keys.includes(rowKey(r))}
                selectDisabled={selection.keys.length >= MAX_COMPARE}
                onSelect={() => selection.toggle(rowKey(r))}
              />
            ))}
          </AnimatePresence>
        </ul>
      )}

      <CompareBar count={selection.keys.length} onCompare={startCompare} onClear={selection.clear} />
      <CompareView items={comparing} onClose={() => setComparing(null)} />

      <CandidateDrawer
        jobId={openRow?.job_id ?? ""}
        candidate={openRow ? (openRow.candidate as ScoredCandidate) : null}
        rank={openIdx + 1}
        total={scored.length}
        onClose={closeDrawer}
        onStep={step}
      />

      <Modal
        open={confirm !== null}
        onClose={() => setConfirm(null)}
        locked={deleting}
        size="sm"
        title="Delete this candidate?"
        description={
          confirm
            ? `${displayName(confirm.candidate)}'s record and stored resume (${confirm.candidate.filename}) will be permanently removed.`
            : undefined
        }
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
              className="btn-primary !bg-rose-600 !shadow-rose-600/20 hover:!bg-rose-700"
            >
              {deleting ? <LoaderCircle className="size-4 animate-spin" aria-hidden /> : <Trash2 className="size-4" aria-hidden />}
              Delete candidate
            </button>
          </>
        }
      >
        <p className="text-sm text-slate-600">This can't be undone.</p>
      </Modal>
    </div>
  );
}

function Row({
  row,
  onOpen,
  onDelete,
  selected,
  selectDisabled,
  onSelect,
}: {
  row: LibraryCandidate;
  onOpen: () => void;
  onDelete: () => void;
  selected: boolean;
  selectDisabled: boolean;
  onSelect: () => void;
}) {
  const c = row.candidate;
  const download = useDownload();
  const name = displayName(c);
  const scored = isScored(c);
  const active = c.status === "pending" || c.status === "processing";
  const failed = c.status === "error";
  const rec = scored ? REC_STYLE[c.narrative.recommendation] : null;
  const skills = c.match?.matched_skills ?? c.resume?.skills ?? [];

  return (
    <motion.li
      layout
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, scale: 0.97, transition: { duration: 0.15 } }}
      transition={{ duration: 0.35, ease: EASE }}
      className={cn("glass group flex items-stretch gap-1 rounded-2xl", selected && "ring-2 ring-violet-400/70")}
    >
      {scored && (
        <div className="flex items-center pl-3">
          <CompareCheckbox
            checked={selected}
            disabled={selectDisabled && !selected}
            label={`Select ${name} to compare`}
            onChange={onSelect}
          />
        </div>
      )}
      <button
        type="button"
        onClick={onOpen}
        disabled={!scored}
        aria-label={scored ? `${name}, score ${c.match.match_score}. Open details` : name}
        className="flex min-w-0 flex-1 items-center gap-4 rounded-2xl p-3.5 text-left disabled:cursor-default sm:p-4"
      >
        <Avatar name={name} />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <p className="truncate font-semibold">{name}</p>
            {rec && scored && (
              <span className={cn("chip", rec.badge)}>
                <span className={cn("mr-1.5 size-1.5 rounded-full", rec.dot)} aria-hidden />
                {c.narrative.recommendation}
              </span>
            )}
            {active && (
              <span className="chip bg-violet-50 text-violet-700 ring-violet-600/20">
                <LoaderCircle className="mr-1 size-3 animate-spin" aria-hidden /> Screening…
              </span>
            )}
            {failed && (
              <span className="chip bg-rose-50 text-rose-700 ring-rose-600/20">
                <CircleAlert className="mr-1 size-3" aria-hidden /> Couldn't read
              </span>
            )}
          </div>
          <p className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-slate-500">
            <span className="inline-flex items-center gap-1">
              <Briefcase className="size-3.5" aria-hidden />
              {row.role_title || "Untitled role"}
            </span>
            {c.resume?.email && (
              <span className="inline-flex items-center gap-1">
                <Mail className="size-3.5" aria-hidden />
                {c.resume.email}
              </span>
            )}
            {c.resume?.phone && (
              <span className="inline-flex items-center gap-1">
                <Phone className="size-3.5" aria-hidden />
                {c.resume.phone}
              </span>
            )}
          </p>
          <p className="mt-0.5 flex flex-wrap items-center gap-x-3 text-xs text-slate-400">
            <span className="inline-flex items-center gap-1">
              <FileText className="size-3.5" aria-hidden />
              {c.filename}
            </span>
            <span>Screened {fmtDate(row.created_at)}</span>
            {c.resume && c.resume.total_years_experience > 0 && <span>{c.resume.total_years_experience} yrs experience</span>}
          </p>
          {failed && c.error && <p className="mt-1 text-xs text-rose-600">{c.error}</p>}
          {skills.length > 0 && (
            <div className="mt-2 hidden flex-wrap gap-1 md:flex">
              {skills.slice(0, 6).map((s) => (
                <span key={s} className="rounded-md bg-slate-100 px-1.5 py-0.5 text-[11px] font-medium text-slate-600">
                  {s}
                </span>
              ))}
              {skills.length > 6 && <span className="px-1 py-0.5 text-[11px] text-slate-400">+{skills.length - 6}</span>}
            </div>
          )}
        </div>
        {scored && (
          <div className="hidden shrink-0 gap-4 text-center text-[11px] text-slate-500 lg:flex">
            <div>
              <p className="font-display text-base font-semibold tabular-nums text-slate-800">{c.match.skills_match_pct}%</p>
              Skills
            </div>
            <div>
              <p className="font-display text-base font-semibold tabular-nums text-slate-800">{c.match.experience_match_pct}%</p>
              Experience
            </div>
          </div>
        )}
        {scored && <ScoreRing score={c.match.match_score} size={52} />}
      </button>
      <div className="flex flex-col justify-center gap-1 pr-2.5">
        <button
          type="button"
          onClick={() => download(resumeUrl(row.job_id, c.id), c.filename)}
          aria-label={`Download resume of ${name}`}
          title="Download resume"
          className="rounded-full p-2 text-slate-500 transition hover:bg-white hover:text-violet-700"
        >
          <Download className="size-4" />
        </button>
        <button
          type="button"
          onClick={onDelete}
          disabled={!canDelete(row)}
          aria-label={`Delete ${name}`}
          title={canDelete(row) ? "Delete candidate" : "Still screening"}
          className="rounded-full p-2 text-slate-500 transition hover:bg-rose-50 hover:text-rose-600 disabled:opacity-30 disabled:hover:bg-transparent disabled:hover:text-slate-500"
        >
          <Trash2 className="size-4" />
        </button>
      </div>
    </motion.li>
  );
}
