import { Briefcase, CircleCheck, FileChartColumn, GitCompareArrows, ScanText, type LucideIcon } from "lucide-react";
import { motion } from "motion/react";
import { useEffect, useState } from "react";
import { EASE, cn, formatDuration } from "../lib/format";
import type { Job } from "../types";
import AnimatedNumber from "./AnimatedNumber";

interface Agent {
  key: "jd" | "resume" | "matching" | "report";
  name: string;
  desc: string;
  icon: LucideIcon;
}

const AGENTS: Agent[] = [
  { key: "jd", name: "JD Agent", desc: "Reads the role and must-haves", icon: Briefcase },
  { key: "resume", name: "Resume Agent", desc: "Extracts skills and experience", icon: ScanText },
  { key: "matching", name: "Matching Agent", desc: "Scores fit, strengths and gaps", icon: GitCompareArrows },
  { key: "report", name: "Report Agent", desc: "Writes the recommendation", icon: FileChartColumn },
];

interface Props {
  job: Job;
}

export default function PipelinePanel({ job }: Props) {
  const startedAt = job.created_at * 1000;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, []);

  const pct = job.total ? (job.completed / job.total) * 100 : 0;
  const elapsed = now - startedAt;
  const eta = job.completed > 0 ? (elapsed / job.completed) * (job.total - job.completed) : null;

  const counts = { resume: 0, matching: 0, report: 0 };
  for (const c of job.candidates) if (c.status === "processing" && c.stage) counts[c.stage]++;

  const state = (a: Agent): "done" | "active" | "idle" => {
    if (a.key === "jd") return job.job_profile ? "done" : "active";
    if (!job.job_profile) return "idle";
    return counts[a.key] > 0 ? "active" : job.completed === job.total ? "done" : "idle";
  };

  return (
    <motion.section
      initial={{ opacity: 0, y: 16 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -12, transition: { duration: 0.25 } }}
      transition={{ duration: 0.5, ease: EASE }}
      aria-label="Screening progress"
      className="glass relative overflow-hidden rounded-3xl p-5 sm:p-7"
    >
      <div className="flex flex-col gap-6 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-xs font-semibold uppercase tracking-widest text-violet-600">Screening in progress</p>
          <h2 className="mt-1 font-display text-2xl font-semibold tracking-tight sm:text-3xl" aria-live="polite">
            {job.job_profile ? (
              <>
                Reviewing candidates for <span className="text-violet-700">{job.job_profile.role_title}</span>
              </>
            ) : (
              "Understanding the job description…"
            )}
          </h2>
        </div>
        <div className="flex items-end gap-6">
          <div className="text-right">
            <p className="font-display text-4xl font-semibold tracking-tight">
              <AnimatedNumber value={pct} suffix="%" duration={0.6} />
            </p>
            <p className="text-xs text-slate-500 tabular-nums">
              {job.completed} of {job.total} done · {formatDuration(elapsed)}
              {eta !== null && job.completed < job.total && <> · ~{formatDuration(eta)} left</>}
            </p>
          </div>
        </div>
      </div>

      {/* Progress bar */}
      <div
        className="relative mt-5 h-2.5 overflow-hidden rounded-full bg-slate-900/5"
        role="progressbar"
        aria-label="Candidates screened"
        aria-valuemin={0}
        aria-valuemax={job.total}
        aria-valuenow={job.completed}
      >
        <motion.div
          className="relative h-full overflow-hidden rounded-full bg-gradient-to-r from-violet-600 via-indigo-500 to-sky-400"
          initial={{ width: 0 }}
          animate={{ width: `${Math.max(pct, 3)}%` }}
          transition={{ duration: 0.8, ease: EASE }}
        >
          <span className="shimmer absolute inset-0" />
        </motion.div>
      </div>

      {/* Agent pipeline */}
      <ol className="mt-7 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {AGENTS.map((a, i) => {
          const s = state(a);
          const Icon = a.icon;
          const count = a.key === "jd" ? null : counts[a.key];
          return (
            <motion.li
              key={a.key}
              initial={{ opacity: 0, y: 12 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: 0.1 + i * 0.08, duration: 0.5, ease: EASE }}
              className={cn(
                "relative flex items-center gap-3 overflow-hidden rounded-2xl border p-3.5 transition-colors duration-500",
                s === "active" && "border-violet-300 bg-white shadow-lg shadow-violet-500/10",
                s === "done" && "border-emerald-200 bg-emerald-50/60",
                s === "idle" && "border-slate-200/70 bg-white/40",
              )}
            >
              {s === "active" && (
                <motion.span
                  aria-hidden
                  className="absolute inset-0 rounded-2xl ring-2 ring-violet-400/50"
                  animate={{ opacity: [0.2, 1, 0.2] }}
                  transition={{ duration: 1.8, repeat: Infinity, ease: "easeInOut" }}
                />
              )}
              <span
                className={cn(
                  "relative grid size-10 shrink-0 place-items-center rounded-xl transition-colors duration-500",
                  s === "active" && "bg-gradient-to-br from-violet-600 to-indigo-600 text-white",
                  s === "done" && "bg-emerald-500 text-white",
                  s === "idle" && "bg-slate-100 text-slate-400",
                )}
              >
                {s === "done" ? <CircleCheck className="size-5" aria-hidden /> : <Icon className="size-5" aria-hidden />}
                {s === "active" && (
                  <motion.span
                    aria-hidden
                    className="absolute inset-0 rounded-xl ring-4 ring-violet-400/40"
                    animate={{ scale: [1, 1.18, 1], opacity: [0.8, 0, 0.8] }}
                    transition={{ duration: 1.8, repeat: Infinity, ease: "easeOut" }}
                  />
                )}
              </span>
              <div className="min-w-0">
                <p className="flex items-center gap-2 text-sm font-semibold">
                  {a.name}
                  {count !== null && count > 0 && (
                    <motion.span
                      key={count}
                      initial={{ scale: 1.4 }}
                      animate={{ scale: 1 }}
                      className="rounded-full bg-violet-100 px-1.5 text-[10px] font-bold tabular-nums text-violet-700"
                    >
                      {count}
                    </motion.span>
                  )}
                </p>
                <p className="truncate text-xs text-slate-500">{a.desc}</p>
              </div>
              <span className="sr-only">
                {s === "active" ? "working" : s === "done" ? "complete" : "waiting"}
              </span>
            </motion.li>
          );
        })}
      </ol>
    </motion.section>
  );
}
