import {
  CircleCheck,
  CodeXml,
  ExternalLink,
  FileJson,
  FileText,
  LoaderCircle,
  RefreshCw,
  Search,
  Star,
  TriangleAlert,
} from "lucide-react";
import { motion } from "motion/react";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { analyzeGithub, getGithub, githubReportUrl } from "../api";
import { EASE, cn } from "../lib/format";
import type { Candidate, GithubView } from "../types";
import { useDownload } from "./useDownload";

const POLL_MS = 3000;

/** Optional GitHub analysis for one candidate. Informational only: never part of the match score. */
export default function GithubPanel({ jobId, candidate }: { jobId: string; candidate: Candidate }) {
  const hasUrl = Boolean(candidate.github_url);
  const download = useDownload();
  const [view, setView] = useState<GithubView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [runs, setRuns] = useState(0); // bumped after a re-run starts, restarts polling

  // Load, then poll while the analysis is running.
  useEffect(() => {
    setView(null);
    setError(null);
    if (!hasUrl || !jobId) return;
    const ctrl = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = async () => {
      try {
        const v = await getGithub(jobId, candidate.id, ctrl.signal);
        setView(v);
        setError(null);
        if (v.status === "pending") timer = setTimeout(load, POLL_MS);
      } catch (e) {
        if (!ctrl.signal.aborted) setError(e instanceof Error ? e.message : "Couldn't load the GitHub analysis");
      }
    };
    load();
    return () => {
      ctrl.abort();
      clearTimeout(timer);
    };
  }, [jobId, candidate.id, hasUrl, runs]);

  const rerun = useCallback(async () => {
    setBusy(true);
    try {
      await analyzeGithub(jobId, candidate.id);
      setRuns((r) => r + 1);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't start the GitHub analysis");
    } finally {
      setBusy(false);
    }
  }, [jobId, candidate.id]);

  if (!hasUrl) {
    return (
      <p className="rounded-2xl border border-dashed border-slate-200 bg-white/60 p-4 text-sm text-slate-500">
        No GitHub profile found in the resume, so GitHub analysis was skipped. This doesn't affect the match score.
      </p>
    );
  }

  const profileUrl = view?.profile_url || candidate.github_url!;
  const username = view?.username || profileUrl.split("/").pop();

  return (
    <div className="rounded-3xl border border-slate-200/70 bg-white p-5" aria-live="polite" aria-busy={view?.status === "pending"}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <a
          href={profileUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="flex items-center gap-1.5 text-sm font-semibold text-slate-800 hover:text-violet-700"
        >
          github.com/{username}
          <ExternalLink className="size-3.5" aria-hidden />
          <span className="sr-only">(opens in a new tab)</span>
        </a>
        {view?.status === "done" && (
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => download(githubReportUrl(jobId, candidate.id, "pdf"), `github-report-${candidate.id}.pdf`)}
              className="btn-ghost !px-3 !py-1.5 text-xs"
            >
              <FileText className="size-3.5" aria-hidden /> PDF
            </button>
            <button
              type="button"
              onClick={() => download(githubReportUrl(jobId, candidate.id, "json"), `github-report-${candidate.id}.json`)}
              className="btn-ghost !px-3 !py-1.5 text-xs"
            >
              <FileJson className="size-3.5" aria-hidden /> JSON
            </button>
          </div>
        )}
      </div>
      <p className="mt-1 text-xs text-slate-400">Informational only. Not part of the match score or recommendation.</p>

      <div className="mt-4">
        {error ? (
          <Notice tone="warn" text={error} action={<RetryButton onClick={rerun} busy={busy} />} />
        ) : !view || view.status === "pending" ? (
          <p className="flex items-center gap-2 text-sm text-slate-500">
            <LoaderCircle className="size-4 animate-spin text-violet-500" aria-hidden />
            Analyzing public GitHub activity…
          </p>
        ) : view.status === "done" && view.report ? (
          <Report view={view} />
        ) : (
          <Notice
            tone={view.status === "not_found" ? "neutral" : "warn"}
            text={
              view.message ||
              (view.status === "rate_limited" ? "GitHub's rate limit was reached." : "The GitHub analysis couldn't be completed.")
            }
            action={view.status !== "not_found" ? <RetryButton onClick={rerun} busy={busy} /> : null}
          />
        )}
      </div>
    </div>
  );
}

function RetryButton({ onClick, busy }: { onClick: () => void; busy: boolean }) {
  return (
    <button type="button" onClick={onClick} disabled={busy} className="btn-ghost !px-3 !py-1.5 text-xs">
      <RefreshCw className={cn("size-3.5", busy && "animate-spin")} aria-hidden /> Run analysis
    </button>
  );
}

function Notice({ tone, text, action }: { tone: "warn" | "neutral"; text: string; action: ReactNode }) {
  return (
    <div
      className={cn(
        "flex flex-wrap items-center justify-between gap-3 rounded-2xl p-3 text-sm",
        tone === "warn" ? "bg-amber-50 text-amber-800" : "bg-slate-50 text-slate-600",
      )}
    >
      <span className="flex items-center gap-2">
        <TriangleAlert className="size-4 shrink-0" aria-hidden />
        {text}
      </span>
      {action}
    </div>
  );
}

const fmt = (n: number | null) => (n === null ? "n/a" : n.toLocaleString());

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-2xl bg-slate-50 p-3">
      <p className="font-display text-xl font-semibold tabular-nums">{value}</p>
      <p className="text-xs text-slate-500">{label}</p>
    </div>
  );
}

function Heading({ children }: { children: ReactNode }) {
  return <h4 className="mb-2 mt-5 text-xs font-semibold uppercase tracking-widest text-slate-500">{children}</h4>;
}

function Bullets({ items, empty, dot }: { items: string[]; empty: string; dot: string }) {
  if (!items.length) return <p className="text-sm text-slate-400">{empty}</p>;
  return (
    <ul className="space-y-2">
      {items.map((s) => (
        <li key={s} className="flex gap-2 text-sm leading-relaxed text-slate-700">
          <span className={cn("mt-2 size-1.5 shrink-0 rounded-full", dot)} aria-hidden />
          {s}
        </li>
      ))}
    </ul>
  );
}

function Report({ view }: { view: GithubView }) {
  const { metrics: m, narrative: n } = view.report!;
  const limits = [...n.data_limitations, ...m.partial];
  return (
    <>
      <p className="text-[15px] leading-relaxed text-slate-700">{n.overall_summary}</p>

      <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
        <Stat label={`Repos (${m.forked_repos} forks)`} value={String(m.public_repos)} />
        <Stat label="Stars earned" value={m.total_stars.toLocaleString()} />
        <Stat label="Commits" value={fmt(m.commits_total)} />
        <Stat label={`PRs (${fmt(m.prs_merged)} merged)`} value={fmt(m.prs_total)} />
        <Stat label="Issues opened" value={fmt(m.issues_total)} />
        <Stat label="Active days (~90d)" value={String(m.recent_active_days)} />
        <Stat label="Recent pushes" value={String(m.recent_pushes)} />
        <Stat label="Last active" value={m.last_active || "-"} />
      </div>

      {m.languages.length > 0 && (
        <>
          <Heading>Languages</Heading>
          <ul className="space-y-1.5">
            {m.languages.map((l, i) => (
              <li key={l.name} className="grid grid-cols-[7rem_1fr_3rem] items-center gap-3 text-sm">
                <span className="truncate text-slate-700">{l.name}</span>
                <div
                  className="h-2 overflow-hidden rounded-full bg-slate-100"
                  role="progressbar"
                  aria-label={`${l.name} share`}
                  aria-valuenow={l.pct}
                  aria-valuemin={0}
                  aria-valuemax={100}
                >
                  <motion.div
                    className="h-full rounded-full bg-gradient-to-r from-violet-600 to-sky-500"
                    initial={{ width: 0 }}
                    animate={{ width: `${l.pct}%` }}
                    transition={{ duration: 0.8, ease: EASE, delay: 0.1 + i * 0.04 }}
                  />
                </div>
                <span className="text-right tabular-nums text-slate-500">{l.pct}%</span>
              </li>
            ))}
          </ul>
        </>
      )}

      <Heading>
        <span className="flex items-center gap-2">
          <CircleCheck className="size-3.5 text-emerald-500" aria-hidden /> Technical strengths
        </span>
      </Heading>
      <Bullets items={n.technical_strengths} empty="None identified" dot="bg-emerald-500" />

      <Heading>
        <span className="flex items-center gap-2">
          <CodeXml className="size-3.5" aria-hidden /> Project insights
        </span>
      </Heading>
      <Bullets items={n.project_insights} empty="None" dot="bg-violet-500" />
      {m.top_repos.length > 0 && (
        <ul className="mt-3 grid gap-2 sm:grid-cols-2">
          {m.top_repos.map((r) => (
            <li key={r.name} className="rounded-2xl border border-slate-100 p-3 text-sm">
              <a href={r.url} target="_blank" rel="noopener noreferrer" className="font-medium hover:text-violet-700">
                {r.name}
                <span className="sr-only"> (opens in a new tab)</span>
              </a>
              {r.description && <p className="mt-0.5 line-clamp-2 text-xs text-slate-500">{r.description}</p>}
              <p className="mt-1.5 flex items-center gap-3 text-xs text-slate-400">
                {r.language && <span>{r.language}</span>}
                <span className="flex items-center gap-1">
                  <Star className="size-3" aria-hidden /> {r.stars}
                  <span className="sr-only">stars</span>
                </span>
                {r.pushed_at && <span>updated {r.pushed_at}</span>}
              </p>
            </li>
          ))}
        </ul>
      )}

      <Heading>Contribution summary</Heading>
      <p className="text-sm leading-relaxed text-slate-700">{n.contribution_summary}</p>

      <Heading>
        <span className="flex items-center gap-2">
          <Search className="size-3.5 text-amber-500" aria-hidden /> Areas requiring review
        </span>
      </Heading>
      <Bullets items={n.areas_requiring_review} empty="Nothing flagged" dot="bg-amber-500" />

      {limits.length > 0 && (
        <>
          <Heading>Data limitations</Heading>
          <Bullets items={limits} empty="" dot="bg-slate-300" />
        </>
      )}
    </>
  );
}
