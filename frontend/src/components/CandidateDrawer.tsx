import {
  Award,
  Briefcase,
  ChevronLeft,
  ChevronRight,
  CircleCheck,
  ClipboardList,
  FolderGit2,
  GitBranch,
  GraduationCap,
  Info,
  Mail,
  Phone,
  TriangleAlert,
  X,
} from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useRef, type ReactNode } from "react";
import { EASE, REC_STYLE, cn, displayName } from "../lib/format";
import type { ScoredCandidate } from "../types";
import { Avatar } from "./CandidateRow";
import BriefingActions from "./BriefingActions";
import DownloadMenu from "./DownloadMenu";
import GithubPanel from "./GithubPanel";
import ScoreExplanation, { QualityFlags } from "./ScoreExplanation";
import ScoreRing from "./ScoreRing";

interface Props {
  jobId: string;
  candidate: ScoredCandidate | null;
  rank: number;
  total: number;
  onClose: () => void;
  onStep: (dir: -1 | 1) => void;
}

const section = {
  hidden: { opacity: 0, y: 14 },
  show: (i: number) => ({ opacity: 1, y: 0, transition: { duration: 0.45, ease: EASE, delay: 0.12 + i * 0.05 } }),
};

function Section({ i, title, icon, children }: { i: number; title: string; icon: ReactNode; children: ReactNode }) {
  return (
    <motion.section variants={section} custom={i} initial="hidden" animate="show" className="mt-7">
      <h3 className="mb-3 flex items-center gap-2 text-xs font-semibold uppercase tracking-widest text-slate-500">
        {icon}
        {title}
      </h3>
      {children}
    </motion.section>
  );
}

function Bar({ label, pct }: { label: string; pct: number }) {
  return (
    <div className="rounded-2xl border border-slate-100 bg-white p-4">
      <div className="flex items-baseline justify-between">
        <span className="text-sm font-medium text-slate-600">{label}</span>
        <span className="font-display text-2xl font-semibold tabular-nums">{pct}%</span>
      </div>
      <div
        className="mt-2 h-2 overflow-hidden rounded-full bg-slate-100"
        role="progressbar"
        aria-label={label}
        aria-valuenow={pct}
        aria-valuemin={0}
        aria-valuemax={100}
      >
        <motion.div
          className="h-full rounded-full bg-gradient-to-r from-violet-600 to-sky-500"
          initial={{ width: 0 }}
          animate={{ width: `${pct}%` }}
          transition={{ duration: 1, ease: EASE, delay: 0.3 }}
        />
      </div>
    </div>
  );
}

function Chips({ items, tone, empty }: { items: string[]; tone: "good" | "bad" | "neutral"; empty: string }) {
  if (!items.length) return <p className="text-sm text-slate-400">{empty}</p>;
  const cls = {
    good: "bg-emerald-50 text-emerald-700 ring-emerald-600/15",
    bad: "bg-rose-50 text-rose-700 ring-rose-600/15",
    neutral: "bg-slate-50 text-slate-600 ring-slate-500/15",
  }[tone];
  return (
    <div className="flex flex-wrap gap-1.5">
      {items.map((s, i) => (
        <motion.span
          key={s}
          initial={{ opacity: 0, scale: 0.8 }}
          animate={{ opacity: 1, scale: 1 }}
          transition={{ delay: 0.25 + i * 0.025, type: "spring", stiffness: 500, damping: 30 }}
          className={cn("chip py-1", cls)}
        >
          {s}
        </motion.span>
      ))}
    </div>
  );
}

export default function CandidateDrawer({ jobId, candidate, rank, total, onClose, onStep }: Props) {
  const panel = useRef<HTMLDivElement>(null);
  const lastFocus = useRef<HTMLElement | null>(null);
  const open = candidate !== null;

  // Keyboard: Esc closes, arrows step through candidates, Tab stays inside.
  useEffect(() => {
    if (!open) return;
    lastFocus.current ??= document.activeElement as HTMLElement;
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (e.key === "Escape") onClose();
      else if (tag !== "INPUT" && tag !== "SELECT" && e.key === "ArrowLeft") onStep(-1);
      else if (tag !== "INPUT" && tag !== "SELECT" && e.key === "ArrowRight") onStep(1);
      else if (e.key === "Tab" && panel.current) {
        const els = panel.current.querySelectorAll<HTMLElement>('a[href],button:not([disabled]),[tabindex]:not([tabindex="-1"])');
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
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = prevOverflow;
    };
  }, [open, onClose, onStep]);

  useEffect(() => {
    if (open) panel.current?.focus();
    else if (lastFocus.current) {
      lastFocus.current.focus();
      lastFocus.current = null;
    }
  }, [open, candidate?.id]);

  return (
    <AnimatePresence>
      {candidate && (
        <div className="fixed inset-0 z-50" role="presentation">
          <motion.div
            className="absolute inset-0 bg-ink/30 backdrop-blur-sm"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={onClose}
          />
          <motion.div
            ref={panel}
            role="dialog"
            aria-modal="true"
            aria-labelledby="drawer-title"
            tabIndex={-1}
            initial={{ x: "100%" }}
            animate={{ x: 0 }}
            exit={{ x: "100%" }}
            transition={{ type: "spring", stiffness: 320, damping: 36 }}
            className="absolute inset-y-0 right-0 flex w-full max-w-2xl flex-col bg-canvas shadow-2xl outline-none sm:rounded-l-3xl"
          >
            {/* Top bar */}
            <div className="flex items-center justify-between border-b border-slate-200/70 px-5 py-3">
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => onStep(-1)}
                  disabled={rank <= 1}
                  aria-label="Previous candidate"
                  className="rounded-full p-2 text-slate-500 transition hover:bg-white disabled:opacity-30"
                >
                  <ChevronLeft className="size-5" />
                </button>
                <span className="text-xs font-medium tabular-nums text-slate-500">
                  {rank} / {total}
                </span>
                <button
                  type="button"
                  onClick={() => onStep(1)}
                  disabled={rank >= total}
                  aria-label="Next candidate"
                  className="rounded-full p-2 text-slate-500 transition hover:bg-white disabled:opacity-30"
                >
                  <ChevronRight className="size-5" />
                </button>
              </div>
              <div className="flex items-center gap-2">
                <DownloadMenu jobId={jobId} candidateId={candidate.id} label="Report" variant="ghost" />
                <button
                  type="button"
                  onClick={onClose}
                  aria-label="Close details"
                  className="rounded-full p-2 text-slate-500 transition hover:bg-white hover:text-slate-900"
                >
                  <X className="size-5" />
                </button>
              </div>
            </div>

            <AnimatePresence mode="wait" initial={false}>
              <motion.div
                key={candidate.id}
                initial={{ opacity: 0, x: 24 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: -24 }}
                transition={{ duration: 0.25, ease: EASE }}
                className="scrollbar-thin flex-1 overflow-y-auto px-5 pb-10 pt-6 sm:px-8"
              >
                <DrawerBody c={candidate} jobId={jobId} />
              </motion.div>
            </AnimatePresence>
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
}

function DrawerBody({ c, jobId }: { c: ScoredCandidate; jobId: string }) {
  const { resume: r, match: m, narrative: n } = c;
  const name = displayName(c);
  const rec = REC_STYLE[n.recommendation];

  return (
    <>
      {/* Identity */}
      <div className="flex items-start gap-4">
        <Avatar name={name} size="lg" />
        <div className="min-w-0 flex-1">
          <h2 id="drawer-title" className="font-display text-2xl font-semibold tracking-tight">
            {name}
          </h2>
          <p className="truncate text-sm text-slate-500">
            {c.filename} · {r.total_years_experience} yrs experience
          </p>
          <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-sm text-slate-600">
            {r.email && (
              <a href={`mailto:${r.email}`} className="flex items-center gap-1.5 hover:text-violet-700">
                <Mail className="size-3.5" aria-hidden /> {r.email}
              </a>
            )}
            {r.phone && (
              <a href={`tel:${r.phone.replace(/[^\d+]/g, "")}`} className="flex items-center gap-1.5 hover:text-violet-700">
                <Phone className="size-3.5" aria-hidden /> {r.phone}
              </a>
            )}
          </div>
        </div>
        <ScoreRing score={m.match_score} size={84} stroke={7} label delay={0.15} />
      </div>

      <QualityFlags flags={c.flags ?? []} />

      {/* Recommendation */}
      <motion.div
        variants={section}
        custom={0}
        initial="hidden"
        animate="show"
        className="mt-6 rounded-3xl border border-slate-200/70 bg-white p-5"
      >
        <div className="flex flex-wrap items-center gap-2">
          <span className={cn("chip py-1 text-sm", rec.badge)}>
            <span className={cn("mr-2 size-2 rounded-full", rec.dot)} aria-hidden />
            {n.recommendation}
          </span>
          <span className="chip bg-slate-50 py-1 text-slate-600 ring-slate-500/15">{m.match_level} match</span>
        </div>
        <p className="mt-3 text-[15px] leading-relaxed text-slate-700">{n.candidate_summary}</p>
        <p className="mt-3 border-l-2 border-violet-300 pl-3 text-sm leading-relaxed text-slate-600">
          {n.recommendation_rationale}
        </p>
      </motion.div>

      <motion.div variants={section} custom={1} initial="hidden" animate="show" className="mt-4 grid gap-3 sm:grid-cols-2">
        <Bar label="Skills match" pct={m.skills_match_pct} />
        <Bar label="Experience match" pct={m.experience_match_pct} />
      </motion.div>
      <motion.p variants={section} custom={1} initial="hidden" animate="show" className="mt-3 text-sm text-slate-600">
        {m.experience_assessment}
      </motion.p>

      <div className="grid gap-x-6 sm:grid-cols-2">
        <Section i={2} title="Strengths" icon={<CircleCheck className="size-3.5 text-emerald-500" aria-hidden />}>
          <ul className="space-y-2">
            {m.strengths.map((s) => (
              <li key={s} className="flex gap-2 text-sm leading-relaxed text-slate-700">
                <span className="mt-2 size-1.5 shrink-0 rounded-full bg-emerald-500" aria-hidden />
                {s}
              </li>
            ))}
          </ul>
        </Section>
        <Section i={3} title="Gaps" icon={<TriangleAlert className="size-3.5 text-amber-500" aria-hidden />}>
          {m.gaps.length ? (
            <ul className="space-y-2">
              {m.gaps.map((g) => (
                <li key={g} className="flex gap-2 text-sm leading-relaxed text-slate-700">
                  <span className="mt-2 size-1.5 shrink-0 rounded-full bg-amber-500" aria-hidden />
                  {g}
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-slate-400">No significant gaps found</p>
          )}
        </Section>
      </div>

      <Section i={4} title="Matched skills" icon={null}>
        <Chips items={m.matched_skills} tone="good" empty="None" />
      </Section>
      <Section i={5} title="Missing skills" icon={null}>
        <Chips items={m.missing_skills} tone="bad" empty="Covers every required skill" />
      </Section>

      {(m.breakdown || (m.requirements?.length ?? 0) > 0) && (
        <Section i={6} title="How the score was calculated" icon={<Info className="size-3.5" aria-hidden />}>
          <ScoreExplanation match={m} />
        </Section>
      )}

      {r.work_experience.length > 0 && (
        <Section i={6} title="Experience" icon={<Briefcase className="size-3.5" aria-hidden />}>
          <ol className="relative space-y-5 border-l border-slate-200 pl-5">
            {r.work_experience.map((w, i) => (
              <li key={`${w.company}-${i}`} className="relative">
                <span className="absolute -left-[25px] top-1.5 size-2.5 rounded-full border-2 border-canvas bg-violet-500" aria-hidden />
                <p className="text-sm font-semibold">
                  {w.title} <span className="font-normal text-slate-500">· {w.company}</span>
                </p>
                <p className="text-xs text-slate-400">{w.duration}</p>
                {w.highlights.length > 0 && (
                  <ul className="mt-1.5 space-y-1">
                    {w.highlights.map((h) => (
                      <li key={h} className="text-sm leading-relaxed text-slate-600">
                        {h}
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            ))}
          </ol>
        </Section>
      )}

      <div className="grid gap-x-6 sm:grid-cols-2">
        {r.education.length > 0 && (
          <Section i={7} title="Education" icon={<GraduationCap className="size-3.5" aria-hidden />}>
            <ul className="space-y-2">
              {r.education.map((e, i) => (
                <li key={i} className="text-sm">
                  <p className="font-medium">{e.degree}</p>
                  <p className="text-slate-500">
                    {e.institution}
                    {e.year && ` · ${e.year}`}
                  </p>
                </li>
              ))}
            </ul>
          </Section>
        )}
        {r.certifications.length > 0 && (
          <Section i={8} title="Certifications" icon={<Award className="size-3.5" aria-hidden />}>
            <Chips items={r.certifications} tone="neutral" empty="" />
          </Section>
        )}
      </div>

      {r.projects.length > 0 && (
        <Section i={9} title="Projects" icon={<FolderGit2 className="size-3.5" aria-hidden />}>
          <ul className="space-y-1.5">
            {r.projects.map((p) => (
              <li key={p} className="text-sm leading-relaxed text-slate-600">
                {p}
              </li>
            ))}
          </ul>
        </Section>
      )}

      <Section i={10} title="Interview" icon={<ClipboardList className="size-3.5" aria-hidden />}>
        <BriefingActions jobId={jobId} candId={c.id} name={name} />
      </Section>

      <Section i={11} title="GitHub analysis" icon={<GitBranch className="size-3.5" aria-hidden />}>
        <GithubPanel jobId={jobId} candidate={c} />
      </Section>
    </>
  );
}
