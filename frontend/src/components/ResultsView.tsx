import { Briefcase, SearchX, TriangleAlert } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useCallback, useDeferredValue, useMemo, useState } from "react";
import { EASE, RECOMMENDATIONS, displayName, isScored, seniority } from "../lib/format";
import type { Job } from "../types";
import CandidateDrawer from "./CandidateDrawer";
import { CandidateRow, PendingRow } from "./CandidateRow";
import CompareBar, { MAX_COMPARE, useCompareSelection } from "./CompareBar";
import CompareView, { type CompareItem } from "./CompareView";
import DownloadMenu from "./DownloadMenu";
import PipelinePanel from "./PipelinePanel";
import StatsBar from "./StatsBar";
import Toolbar, { type Filter, type SortKey } from "./Toolbar";

interface Props {
  job: Job;
  onRetry: () => void;
}

/** Keeps the open candidate in the URL (?c=) so details can be linked and survive refresh. */
function useOpenCandidate() {
  const [openId, setOpenIdState] = useState<string | null>(() => new URLSearchParams(window.location.search).get("c"));
  const setOpenId = useCallback((id: string | null) => {
    setOpenIdState(id);
    const url = new URL(window.location.href);
    if (id) url.searchParams.set("c", id);
    else url.searchParams.delete("c");
    window.history.replaceState(null, "", url);
  }, []);
  return [openId, setOpenId] as const;
}

export default function ResultsView({ job, onRetry }: Props) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("All");
  const [sort, setSort] = useState<SortKey>("score");
  const [openId, setOpenId] = useOpenCandidate();
  const q = useDeferredValue(query.trim().toLowerCase());
  const selection = useCompareSelection();
  const [comparing, setComparing] = useState<CompareItem[] | null>(null);

  const scored = useMemo(() => job.candidates.filter(isScored), [job]);
  const unfinished = job.candidates.filter((c) => !isScored(c));
  const processing = job.status === "processing";

  const visible = useMemo(() => {
    const list = scored.filter((c) => {
      if (filter !== "All" && c.narrative.recommendation !== filter) return false;
      if (!q) return true;
      const hay = [displayName(c), c.filename, ...c.resume.skills, ...c.match.matched_skills].join(" ").toLowerCase();
      return hay.includes(q);
    });
    const by: Record<SortKey, (a: (typeof list)[0], b: (typeof list)[0]) => number> = {
      score: (a, b) => b.match.match_score - a.match.match_score,
      skills: (a, b) => b.match.skills_match_pct - a.match.skills_match_pct,
      experience: (a, b) => b.match.experience_match_pct - a.match.experience_match_pct,
      name: (a, b) => displayName(a).localeCompare(displayName(b)),
    };
    return [...list].sort(by[sort]);
  }, [scored, filter, q, sort]);

  const counts = useMemo(() => {
    const c = { All: scored.length } as Record<Filter, number>;
    for (const r of RECOMMENDATIONS) c[r] = scored.filter((x) => x.narrative.recommendation === r).length;
    return c;
  }, [scored]);

  const startCompare = () => {
    const items = selection.keys.flatMap((k) => {
      const c = scored.find((x) => x.id === k);
      return c ? [{ key: k, candidate: c }] : [];
    });
    if (items.length >= 2) setComparing(items);
  };

  const openIdx = visible.findIndex((c) => c.id === openId);
  const step = useCallback(
    (dir: -1 | 1) => {
      const next = visible[openIdx + dir];
      if (next) setOpenId(next.id);
    },
    [visible, openIdx, setOpenId],
  );
  const close = useCallback(() => setOpenId(null), [setOpenId]);

  if (job.status === "error") {
    return (
      <motion.div
        initial={{ opacity: 0, y: 16 }}
        animate={{ opacity: 1, y: 0 }}
        role="alert"
        className="glass mx-auto mt-16 max-w-lg rounded-3xl p-8 text-center"
      >
        <span className="mx-auto grid size-14 place-items-center rounded-2xl bg-rose-50 text-rose-600">
          <TriangleAlert className="size-7" aria-hidden />
        </span>
        <h2 className="mt-4 font-display text-2xl font-semibold">Screening couldn't start</h2>
        <p className="mt-2 text-sm text-slate-600">{job.error}</p>
        <button type="button" onClick={onRetry} className="btn-primary mt-6">
          Start over
        </button>
      </motion.div>
    );
  }

  const profile = job.job_profile;

  return (
    <div className="mx-auto max-w-6xl space-y-6 px-4 pb-24 pt-4 sm:px-6">
      <AnimatePresence mode="popLayout">
        {processing && <PipelinePanel key="pipeline" job={job} />}
      </AnimatePresence>

      {/* Role summary */}
      <AnimatePresence>
        {profile && (
          <motion.section
            layout
            initial={{ opacity: 0, y: 16 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.5, ease: EASE }}
            className="flex flex-col gap-5 sm:flex-row sm:items-start sm:justify-between"
          >
            <div className="min-w-0">
              <p className="flex items-center gap-2 text-xs font-semibold uppercase tracking-widest text-slate-500">
                <Briefcase className="size-3.5" aria-hidden />{" "}
                {[job.role_title ? "Saved role" : null, seniority(profile.seniority),
                  profile.min_years_experience ? `${profile.min_years_experience}+ yrs` : null]
                  .filter(Boolean)
                  .join(" · ")}
              </p>
              <h1 className="mt-1 font-display text-3xl font-semibold tracking-tight sm:text-4xl">{profile.role_title}</h1>
              <p className="mt-2 max-w-2xl text-sm leading-relaxed text-slate-600">{profile.summary}</p>
              <div className="mt-3 flex flex-wrap gap-1.5">
                {profile.required_skills.map((s, i) => (
                  <motion.span
                    key={s}
                    initial={{ opacity: 0, y: 6 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ delay: 0.15 + i * 0.03 }}
                    className="chip bg-white text-slate-700 ring-slate-200"
                  >
                    {s}
                  </motion.span>
                ))}
                {profile.nice_to_have_skills.slice(0, 6).map((s) => (
                  <span key={s} className="chip border border-dashed border-slate-300 bg-transparent text-slate-500 ring-0" title="Nice to have">
                    {s}
                  </span>
                ))}
              </div>
            </div>
            <div className="shrink-0">
              <DownloadMenu jobId={job.id} label="Export all" disabled={!scored.length} />
            </div>
          </motion.section>
        )}
      </AnimatePresence>

      {scored.length > 0 && <StatsBar scored={scored} total={job.total} />}

      {scored.length > 0 && (
        <Toolbar
          query={query}
          onQuery={setQuery}
          filter={filter}
          onFilter={setFilter}
          sort={sort}
          onSort={setSort}
          counts={counts}
        />
      )}

      <ul className="space-y-2.5" aria-label="Candidates" aria-live="polite" aria-busy={processing}>
        <AnimatePresence mode="popLayout" initial={false}>
          {visible.map((c, i) => (
            <CandidateRow
              key={c.id}
              c={c}
              rank={i + 1}
              onOpen={() => setOpenId(c.id)}
              selected={selection.keys.includes(c.id)}
              selectDisabled={selection.keys.length >= MAX_COMPARE}
              onSelect={() => selection.toggle(c.id)}
            />
          ))}
          {/* Show in-flight and failed files under the ranked list (hidden when filtering) */}
          {filter === "All" &&
            !q &&
            unfinished
              .sort((a, b) => order(a.status) - order(b.status))
              .slice(0, processing ? 12 : undefined)
              .map((c) => <PendingRow key={c.id} c={c} />)}
        </AnimatePresence>
      </ul>

      {processing && unfinished.length > 12 && (
        <p className="text-center text-xs text-slate-500">+{unfinished.length - 12} more in the queue</p>
      )}

      {scored.length > 0 && visible.length === 0 && (
        <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="py-16 text-center">
          <SearchX className="mx-auto size-10 text-slate-300" aria-hidden />
          <p className="mt-3 font-medium">No candidates match</p>
          <button
            type="button"
            className="mt-2 text-sm font-medium text-violet-700 hover:underline"
            onClick={() => {
              setQuery("");
              setFilter("All");
            }}
          >
            Clear filters
          </button>
        </motion.div>
      )}

      <CompareBar count={selection.keys.length} onCompare={startCompare} onClear={selection.clear} />
      <CompareView items={comparing} onClose={() => setComparing(null)} />

      <CandidateDrawer
        jobId={job.id}
        candidate={openIdx >= 0 ? visible[openIdx] : null}
        rank={openIdx + 1}
        total={visible.length}
        onClose={close}
        onStep={step}
      />
    </div>
  );
}

const order = (s: string) => (s === "processing" ? 0 : s === "pending" ? 1 : 2);
