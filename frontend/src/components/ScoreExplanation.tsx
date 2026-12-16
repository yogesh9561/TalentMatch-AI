import { CircleAlert, CircleCheck, CircleDashed, CircleX, Info, ShieldAlert } from "lucide-react";
import { motion } from "motion/react";
import { EASE, cn } from "../lib/format";
import type { Match, QualityFlag, RequirementAssessment } from "../types";

/** Banner listing why a person should double-check a result, plus notes on how it was produced. */
export function QualityFlags({ flags }: { flags: QualityFlag[] }) {
  if (!flags.length) return null;
  const review = flags.filter((f) => f.level === "review");
  const info = flags.filter((f) => f.level !== "review");
  return (
    <div className="mt-5 space-y-2">
      {review.length > 0 && (
        <div role="alert" className="rounded-2xl border border-amber-200 bg-amber-50 p-4">
          <p className="flex items-center gap-2 text-sm font-semibold text-amber-900">
            <ShieldAlert className="size-4" aria-hidden /> Please review this result manually
          </p>
          <ul className="mt-2 space-y-1.5 text-sm leading-relaxed text-amber-900/90">
            {review.map((f) => (
              <li key={f.code}>{f.message}</li>
            ))}
          </ul>
        </div>
      )}
      {info.length > 0 && (
        <details className="group rounded-2xl border border-slate-200/70 bg-white/70 px-4 py-2.5 text-sm text-slate-600">
          <summary className="flex cursor-pointer list-none items-center gap-2 font-medium text-slate-700 marker:hidden">
            <Info className="size-4 text-slate-400" aria-hidden />
            {info.length} check{info.length === 1 ? "" : "s"} applied to this result
          </summary>
          <ul className="mt-2 space-y-1.5 pb-1 leading-relaxed">
            {info.map((f) => (
              <li key={f.code}>{f.message}</li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

const STATUS = {
  met: { label: "Met", Icon: CircleCheck, tone: "text-emerald-600", bg: "bg-emerald-50" },
  partial: { label: "Partly", Icon: CircleDashed, tone: "text-amber-600", bg: "bg-amber-50" },
  not_met: { label: "Not found", Icon: CircleX, tone: "text-rose-600", bg: "bg-rose-50" },
} as const;

const KIND = { required_skill: "Skill", must_have: "Must-have", nice_to_have: "Nice to have" } as const;

function Row({ a }: { a: RequirementAssessment }) {
  const s = STATUS[a.status];
  return (
    <li className="flex gap-3 rounded-xl border border-slate-100 bg-white p-3">
      <span className={cn("mt-0.5 grid size-6 shrink-0 place-items-center rounded-full", s.bg, s.tone)}>
        <s.Icon className="size-4" aria-hidden />
        <span className="sr-only">{s.label}</span>
      </span>
      <div className="min-w-0 flex-1">
        <p className="flex flex-wrap items-center gap-x-2 text-sm font-medium">
          {a.requirement}
          <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">{KIND[a.kind]}</span>
        </p>
        {a.evidence && a.verified && <p className="mt-0.5 text-xs italic leading-relaxed text-slate-500">&ldquo;{a.evidence}&rdquo;</p>}
        {!a.verified && (
          <p className="mt-0.5 flex items-center gap-1 text-xs text-amber-700">
            <CircleAlert className="size-3" aria-hidden />
            The AI credited this, but it couldn&apos;t be confirmed in the resume, so it counts as not found.
          </p>
        )}
      </div>
    </li>
  );
}

function Part({ label, pct, note }: { label: string; pct: number | null | undefined; note?: string }) {
  if (pct === null || pct === undefined) return null;
  return (
    <div>
      <div className="flex justify-between text-xs">
        <span className="font-medium text-slate-600">{label}</span>
        <span className="tabular-nums text-slate-500">{pct}%</span>
      </div>
      <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-slate-100">
        <motion.div
          className="h-full rounded-full bg-gradient-to-r from-violet-500 to-indigo-500"
          initial={{ width: 0 }}
          animate={{ width: `${pct}%` }}
          transition={{ duration: 0.8, ease: EASE }}
        />
      </div>
      {note && <p className="mt-0.5 text-[11px] text-slate-400">{note}</p>}
    </div>
  );
}

/** Shows exactly how the score was reached, with the resume evidence behind each requirement. */
export default function ScoreExplanation({ match }: { match: Match }) {
  const b = match.breakdown;
  const reqs = match.requirements ?? [];
  if (!b && !reqs.length) return null;
  return (
    <div className="space-y-4">
      {b && (
        <div className="grid gap-3 rounded-2xl border border-slate-100 bg-white p-4 sm:grid-cols-2">
          <Part label="Required skills (45%)" pct={b.skills_pct} />
          <Part label="Experience (30%)" pct={b.experience_pct} />
          <Part label="Must-haves (15%)" pct={b.must_haves_pct} />
          <Part label="Education (10%)" pct={b.education_pct} />
          {b.nice_to_have_bonus > 0 && (
            <p className="text-xs text-slate-500 sm:col-span-2">+{b.nice_to_have_bonus} bonus for nice-to-have skills</p>
          )}
          {b.caps_applied.length > 0 && (
            <p className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900 sm:col-span-2">
              Score limited: {b.caps_applied.join("; ")}.
            </p>
          )}
        </div>
      )}
      {reqs.length > 0 && (
        <ul className="space-y-2" aria-label="Requirement by requirement">
          {reqs.map((a) => (
            <Row key={`${a.kind}:${a.requirement}`} a={a} />
          ))}
        </ul>
      )}
    </div>
  );
}
