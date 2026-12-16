import { ChevronRight, CircleAlert, LoaderCircle, TriangleAlert } from "lucide-react";
import { motion } from "motion/react";
import { forwardRef } from "react";
import { EASE, REC_STYLE, avatarGradient, cn, displayName, initials, trackSpotlight } from "../lib/format";
import type { Candidate, ScoredCandidate } from "../types";
import { CompareCheckbox } from "./CompareBar";
import ScoreRing from "./ScoreRing";

export function Avatar({ name, size = "md" }: { name: string; size?: "md" | "lg" }) {
  return (
    <span
      aria-hidden
      className={cn(
        "grid shrink-0 place-items-center rounded-2xl bg-gradient-to-br font-display font-semibold text-white shadow-sm",
        avatarGradient(name),
        size === "lg" ? "size-14 text-lg" : "size-11 text-sm",
      )}
    >
      {initials(name)}
    </span>
  );
}

function Meter({ label, pct }: { label: string; pct: number }) {
  return (
    <div className="w-24">
      <div className="flex justify-between text-[11px] text-slate-500">
        <span>{label}</span>
        <span className="tabular-nums font-medium text-slate-700">{pct}%</span>
      </div>
      <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-slate-100">
        <motion.div
          className="h-full rounded-full bg-gradient-to-r from-violet-500 to-indigo-500"
          initial={{ width: 0 }}
          animate={{ width: `${pct}%` }}
          transition={{ duration: 0.9, ease: EASE, delay: 0.15 }}
        />
      </div>
    </div>
  );
}

interface RowProps {
  c: ScoredCandidate;
  rank: number;
  onOpen: () => void;
  /** Comparison selection (omit to hide the checkbox) */
  selected?: boolean;
  selectDisabled?: boolean;
  onSelect?: () => void;
}

export const CandidateRow = forwardRef<HTMLLIElement, RowProps>(function CandidateRow(
  { c, rank, onOpen, selected = false, selectDisabled = false, onSelect },
  ref,
) {
  const name = displayName(c);
  const rec = REC_STYLE[c.narrative.recommendation];
  return (
    <motion.li
      ref={ref}
      layout
      initial={{ opacity: 0, y: 20, scale: 0.98 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={{ opacity: 0, scale: 0.97, transition: { duration: 0.15 } }}
      transition={{
        layout: { type: "spring", stiffness: 400, damping: 38 },
        duration: 0.5,
        ease: EASE,
        delay: Math.min(rank - 1, 10) * 0.045,
      }}
      className={onSelect ? "flex items-center gap-2" : undefined}
    >
      {onSelect && (
        <CompareCheckbox
          checked={selected}
          disabled={selectDisabled && !selected}
          label={`Select ${name} to compare`}
          onChange={onSelect}
        />
      )}
      <motion.button
        type="button"
        onClick={onOpen}
        onPointerMove={trackSpotlight}
        whileHover={{ y: -3 }}
        whileTap={{ scale: 0.995 }}
        className={cn(
          "spotlight group glass flex w-full min-w-0 flex-1 items-center gap-4 rounded-2xl p-3.5 text-left transition-[box-shadow,border-color] duration-300 hover:border-violet-200 hover:shadow-[0_16px_44px_-14px_rgb(76_29_149/0.35)] sm:p-4",
          rank === 1 && "ring-1 ring-violet-300/60",
        )}
        aria-label={`${name}, rank ${rank}, score ${c.match.match_score}, ${c.narrative.recommendation}. Open details`}
      >
        <span
          className={cn(
            "hidden w-7 text-center font-display text-sm font-semibold tabular-nums sm:block",
            rank <= 3 ? "text-violet-600" : "text-slate-400",
          )}
        >
          {rank}
        </span>
        <Avatar name={name} />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <p className="truncate font-semibold">{name}</p>
            <span className={cn("chip", rec.badge)}>
              <span className={cn("mr-1.5 size-1.5 rounded-full", rec.dot)} aria-hidden />
              {c.narrative.recommendation}
            </span>
            {c.flags?.some((f) => f.level === "review") && (
              <span className="chip bg-amber-50 text-amber-800 ring-amber-600/20" title="A person should double-check this result">
                <TriangleAlert className="mr-1 size-3" aria-hidden /> Review
              </span>
            )}
          </div>
          <p className="mt-0.5 line-clamp-1 text-sm text-slate-500">{c.narrative.candidate_summary}</p>
          <div className="mt-2 hidden flex-wrap gap-1 md:flex">
            {c.match.matched_skills.slice(0, 5).map((s) => (
              <span key={s} className="rounded-md bg-slate-100 px-1.5 py-0.5 text-[11px] font-medium text-slate-600">
                {s}
              </span>
            ))}
            {c.match.matched_skills.length > 5 && (
              <span className="px-1 py-0.5 text-[11px] text-slate-400">+{c.match.matched_skills.length - 5}</span>
            )}
          </div>
        </div>
        <div className="hidden shrink-0 flex-col gap-2 lg:flex">
          <Meter label="Skills" pct={c.match.skills_match_pct} />
          <Meter label="Experience" pct={c.match.experience_match_pct} />
        </div>
        <ScoreRing score={c.match.match_score} size={56} />
        <ChevronRight
          className="size-5 shrink-0 text-slate-300 transition duration-300 group-hover:translate-x-1 group-hover:text-violet-500"
          aria-hidden
        />
      </motion.button>
    </motion.li>
  );
});

const STAGE_LABEL = { resume: "Reading resume", matching: "Scoring fit", report: "Writing report" } as const;

export const PendingRow = forwardRef<HTMLLIElement, { c: Candidate }>(function PendingRow({ c }, ref) {
  const failed = c.status === "error";
  const active = c.status === "processing";
  return (
    <motion.li
      ref={ref}
      layout
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, scale: 0.97, transition: { duration: 0.15 } }}
      transition={{ layout: { type: "spring", stiffness: 400, damping: 38 }, duration: 0.35, ease: EASE }}
      className={cn(
        "relative flex items-center gap-4 overflow-hidden rounded-2xl border p-3.5 sm:p-4",
        failed ? "border-rose-200 bg-rose-50/60" : "border-slate-200/70 bg-white/50",
      )}
    >
      {active && <span aria-hidden className="shimmer absolute inset-0 opacity-70" />}
      <span
        className={cn(
          "grid size-11 shrink-0 place-items-center rounded-2xl",
          failed ? "bg-rose-100 text-rose-600" : "bg-slate-100 text-slate-400",
        )}
      >
        {failed ? (
          <CircleAlert className="size-5" aria-hidden />
        ) : active ? (
          <LoaderCircle className="size-5 animate-spin text-violet-500" aria-hidden />
        ) : (
          <span className="size-2 rounded-full bg-slate-300" />
        )}
      </span>
      <div className="relative min-w-0 flex-1">
        <p className="truncate text-sm font-medium">{c.resume?.candidate_name || c.filename}</p>
        <p className={cn("truncate text-xs", failed ? "text-rose-600" : "text-slate-500")}>
          {failed ? c.error : active && c.stage ? `${STAGE_LABEL[c.stage]}…` : "Waiting in queue"}
        </p>
      </div>
      {!failed && (
        <div className="relative hidden gap-1 sm:flex" aria-hidden>
          {(["resume", "matching", "report"] as const).map((s, i) => {
            const idx = c.stage ? ["resume", "matching", "report"].indexOf(c.stage) : -1;
            return (
              <span
                key={s}
                className={cn(
                  "h-1.5 w-6 rounded-full transition-colors duration-500",
                  i < idx ? "bg-violet-500" : i === idx ? "animate-pulse bg-violet-400" : "bg-slate-200",
                )}
              />
            );
          })}
        </div>
      )}
    </motion.li>
  );
});
