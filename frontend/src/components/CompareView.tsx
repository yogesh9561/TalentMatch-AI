import { CircleCheck, CircleDashed, CircleX, Minus } from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";
import { REC_STYLE, cn, displayName, scoreColor } from "../lib/format";
import type { RequirementAssessment, ScoredCandidate } from "../types";
import { Avatar } from "./CandidateRow";
import Modal from "./Modal";
import ScoreRing from "./ScoreRing";

export interface CompareItem {
  key: string;
  candidate: ScoredCandidate;
  /** Job role the candidate was screened for (shown when comparing across roles) */
  roleTitle?: string;
}

const norm = (s: string) => s.trim().toLowerCase();

const STATUS = {
  met: { label: "Met", Icon: CircleCheck, tone: "text-emerald-600" },
  partial: { label: "Partly", Icon: CircleDashed, tone: "text-amber-600" },
  not_met: { label: "Not found", Icon: CircleX, tone: "text-rose-500" },
} as const;

const KIND_ORDER = { required_skill: 0, must_have: 1, nice_to_have: 2 } as const;
const KIND_LABEL = { required_skill: "Skill", must_have: "Must-have", nice_to_have: "Nice to have" } as const;

/** Renders one comparison section: a labelled row group with one cell per candidate. */
function Section({ title, cols, children }: { title: string; cols: number; children: ReactNode }) {
  return (
    <>
      <tr>
        <th
          scope="colgroup"
          colSpan={cols + 1}
          className="bg-slate-100 p-0 text-left text-xs font-semibold uppercase tracking-widest text-slate-500"
        >
          <span className="sticky left-0 block w-fit px-4 py-2.5 text-violet-700">{title}</span>
        </th>
      </tr>
      {children}
    </>
  );
}

function Row({ label, sub, cells }: { label: ReactNode; sub?: string; cells: ReactNode[] }) {
  return (
    <tr className="align-top">
      <th
        scope="row"
        className="sticky left-0 z-10 w-36 min-w-32 max-w-44 border-b border-r border-slate-100 bg-canvas px-4 py-3 text-left text-sm font-medium text-slate-700 sm:w-44"
      >
        {label}
        {sub && <span className="mt-0.5 block text-[10px] font-semibold uppercase tracking-wider text-slate-400">{sub}</span>}
      </th>
      {cells.map((c, i) => (
        <td key={i} className="min-w-52 border-b border-l border-slate-100 px-4 py-3 text-sm text-slate-700">
          {c}
        </td>
      ))}
    </tr>
  );
}

function Bar({ pct, best }: { pct: number | null | undefined; best: boolean }) {
  if (pct === null || pct === undefined) return <Minus className="size-4 text-slate-300" aria-label="Not applicable" />;
  return (
    <div>
      <p className={cn("text-sm tabular-nums", best ? "font-semibold text-emerald-700" : "text-slate-600")}>
        {pct}%{best && <span className="sr-only"> (highest)</span>}
      </p>
      <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-slate-100">
        <div className="h-full rounded-full" style={{ width: `${pct}%`, backgroundColor: scoreColor(pct) }} />
      </div>
    </div>
  );
}

/** Highest value among defined numbers; ties all count as best, but only when values actually differ. */
function bests(values: (number | null | undefined)[]): boolean[] {
  const nums = values.filter((v): v is number => typeof v === "number");
  const max = Math.max(...nums);
  const differ = new Set(nums).size > 1;
  return values.map((v) => differ && v === max);
}

function Status({ a }: { a: RequirementAssessment | undefined }) {
  if (!a) return <Minus className="size-4 text-slate-300" aria-label="Not part of this role" />;
  const s = STATUS[a.status];
  return (
    <div title={a.evidence || undefined}>
      <span className={cn("inline-flex items-center gap-1 text-xs font-medium", s.tone)}>
        <s.Icon className="size-4" aria-hidden /> {s.label}
      </span>
      {a.evidence && a.verified && <p className="mt-0.5 line-clamp-2 text-[11px] italic leading-snug text-slate-400">&ldquo;{a.evidence}&rdquo;</p>}
    </div>
  );
}

const SKILL_PREVIEW = 18;

export default function CompareView({ items, onClose }: { items: CompareItem[] | null; onClose: () => void }) {
  return (
    <Modal
      open={items !== null}
      onClose={onClose}
      size="xl"
      title="Compare candidates"
      description={items ? `${items.length} candidates side by side` : undefined}
    >
      {items && <CompareTable items={items} />}
    </Modal>
  );
}

function CompareTable({ items }: { items: CompareItem[] }) {
  const [showAllSkills, setShowAllSkills] = useState(false);
  const cols = items.length;
  const cs = useMemo(() => items.map((i) => i.candidate), [items]);
  const mixedRoles = new Set(items.map((i) => i.roleTitle ?? "")).size > 1;

  // Technical skills: every skill any candidate lists, most common first
  const skillRows = useMemo(() => {
    const byKey = new Map<string, { label: string; has: boolean[]; matched: boolean[] }>();
    cs.forEach((c, idx) => {
      const matched = new Set(c.match.matched_skills.map(norm));
      for (const s of [...c.resume.skills, ...c.match.matched_skills]) {
        const k = norm(s);
        if (!k) continue;
        const row = byKey.get(k) ?? { label: s, has: cs.map(() => false), matched: cs.map(() => false) };
        row.has[idx] = true;
        if (matched.has(k)) row.matched[idx] = true;
        byKey.set(k, row);
      }
    });
    return [...byKey.values()].sort(
      (a, b) => b.has.filter(Boolean).length - a.has.filter(Boolean).length || a.label.localeCompare(b.label),
    );
  }, [cs]);

  // Required skills coverage: union of requirements judged across the candidates
  const reqRows = useMemo(() => {
    const byKey = new Map<string, { label: string; kind: RequirementAssessment["kind"]; per: (RequirementAssessment | undefined)[] }>();
    cs.forEach((c, idx) => {
      for (const r of c.match.requirements ?? []) {
        const k = `${r.kind}:${norm(r.requirement)}`;
        const row = byKey.get(k) ?? { label: r.requirement, kind: r.kind, per: cs.map(() => undefined) };
        row.per[idx] = r;
        byKey.set(k, row);
      }
    });
    return [...byKey.values()].sort((a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind]);
  }, [cs]);

  const coverage = cs.map((c) => {
    const reqs = (c.match.requirements ?? []).filter((r) => r.kind === "required_skill");
    if (reqs.length) {
      return { met: reqs.filter((r) => r.status === "met").length, partial: reqs.filter((r) => r.status === "partial").length, total: reqs.length };
    }
    const met = c.match.matched_skills.length;
    return { met, partial: 0, total: met + c.match.missing_skills.length };
  });

  const scoreBest = bests(cs.map((c) => c.match.match_score));
  const visibleSkills = showAllSkills ? skillRows : skillRows.slice(0, SKILL_PREVIEW);

  return (
    <div className="scrollbar-thin -mx-6 -my-5 max-h-[calc(92vh-5.5rem)] overflow-auto">
      <table className="w-full border-separate border-spacing-0 text-left">
        <caption className="sr-only">Side-by-side comparison of {cols} candidates</caption>
        <thead>
          <tr>
            <td className="sticky left-0 top-0 z-30 border-b border-r border-slate-200 bg-canvas" />
            {items.map(({ key, candidate: c, roleTitle }) => {
              const name = displayName(c);
              const rec = REC_STYLE[c.narrative.recommendation];
              return (
                <th
                  key={key}
                  scope="col"
                  className="sticky top-0 z-20 min-w-52 border-b border-l border-slate-200 bg-canvas px-4 py-4 text-left align-top font-normal"
                >
                  <div className="flex items-center gap-3">
                    <Avatar name={name} />
                    <div className="min-w-0">
                      <p className="truncate font-semibold text-slate-900">{name}</p>
                      {mixedRoles && roleTitle && <p className="truncate text-xs text-slate-500">{roleTitle}</p>}
                    </div>
                  </div>
                  <div className="mt-3 flex items-center gap-3">
                    <ScoreRing score={c.match.match_score} size={52} />
                    <span className={cn("chip", rec.badge)}>
                      <span className={cn("mr-1.5 size-1.5 rounded-full", rec.dot)} aria-hidden />
                      {c.narrative.recommendation}
                    </span>
                  </div>
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          <Section title="Score breakdown" cols={cols}>
            <Row
              label="Overall score"
              sub={mixedRoles ? "Roles differ" : undefined}
              cells={cs.map((c, i) => (
                <p key={i} className={cn("text-lg font-semibold tabular-nums", scoreBest[i] && "text-emerald-700")}>
                  {c.match.match_score}
                  <span className="ml-1 text-xs font-normal text-slate-500">{c.match.match_level}</span>
                </p>
              ))}
            />
            {(
              [
                ["Required skills", "skills_pct"],
                ["Experience", "experience_pct"],
                ["Must-haves", "must_haves_pct"],
                ["Education", "education_pct"],
              ] as const
            ).map(([label, field]) => {
              // Older results have no breakdown: fall back to the two headline percentages
              const vals = cs.map((c) =>
                c.match.breakdown
                  ? c.match.breakdown[field]
                  : field === "skills_pct"
                    ? c.match.skills_match_pct
                    : field === "experience_pct"
                      ? c.match.experience_match_pct
                      : null,
              );
              const best = bests(vals);
              return <Row key={field} label={label} cells={vals.map((v, i) => <Bar key={i} pct={v} best={best[i]} />)} />;
            })}
            <Row
              label="Adjustments"
              cells={cs.map((c, i) => {
                const b = c.match.breakdown;
                if (!b) return <Minus key={i} className="size-4 text-slate-300" aria-label="None" />;
                const notes = [
                  b.nice_to_have_bonus > 0 ? `+${b.nice_to_have_bonus} nice-to-have bonus` : "",
                  ...b.caps_applied.map((x) => `Capped: ${x}`),
                ].filter(Boolean);
                return notes.length ? (
                  <ul key={i} className="space-y-1 text-xs text-slate-600">
                    {notes.map((n) => (
                      <li key={n}>{n}</li>
                    ))}
                  </ul>
                ) : (
                  <span key={i} className="text-xs text-slate-400">None</span>
                );
              })}
            />
          </Section>

          <Section title="Required skills coverage" cols={cols}>
            <Row
              label="Coverage"
              cells={coverage.map((v, i) => (
                <div key={i}>
                  <p className="text-sm font-semibold tabular-nums">
                    {v.met}
                    {v.partial > 0 && <span className="font-normal text-amber-600"> +{v.partial} partly</span>}
                    <span className="font-normal text-slate-500"> of {v.total}</span>
                  </p>
                  <Bar pct={v.total ? Math.round((v.met / v.total) * 100) : null} best={false} />
                </div>
              ))}
            />
            {reqRows.length > 0
              ? reqRows.map((r) => (
                  <Row key={`${r.kind}:${r.label}`} label={r.label} sub={KIND_LABEL[r.kind]} cells={r.per.map((a, i) => <Status key={i} a={a} />)} />
                ))
              : (
                <Row
                  label="Missing skills"
                  cells={cs.map((c, i) => (
                    <p key={i} className="text-xs text-slate-600">{c.match.missing_skills.join(", ") || "None"}</p>
                  ))}
                />
              )}
          </Section>

          <Section title="Technical skills" cols={cols}>
            {visibleSkills.map((s) => (
              <Row
                key={s.label}
                label={s.label}
                cells={s.has.map((has, i) =>
                  has ? (
                    <span key={i} className={cn("inline-flex items-center gap-1 text-xs font-medium", s.matched[i] ? "text-emerald-600" : "text-slate-600")}>
                      <CircleCheck className="size-4" aria-hidden />
                      {s.matched[i] ? "Matches role" : "Listed"}
                    </span>
                  ) : (
                    <Minus key={i} className="size-4 text-slate-300" aria-label="Not listed" />
                  ),
                )}
              />
            ))}
            {skillRows.length === 0 && <Row label="Skills" cells={cs.map((_, i) => <span key={i} className="text-xs text-slate-400">None listed</span>)} />}
            {skillRows.length > SKILL_PREVIEW && (
              <tr>
                <td colSpan={cols + 1} className="px-4 py-2">
                  <button type="button" onClick={() => setShowAllSkills((v) => !v)} className="text-sm font-medium text-violet-700 hover:underline">
                    {showAllSkills ? "Show fewer skills" : `Show all ${skillRows.length} skills`}
                  </button>
                </td>
              </tr>
            )}
          </Section>

          <Section title="Relevant experience" cols={cols}>
            <Row
              label="Total experience"
              cells={cs.map((c, i) => {
                const best = bests(cs.map((x) => x.resume.total_years_experience));
                return (
                  <p key={i} className={cn("tabular-nums", best[i] ? "font-semibold text-emerald-700" : "text-slate-700")}>
                    {c.resume.total_years_experience} yrs
                  </p>
                );
              })}
            />
            <Row
              label="Assessment"
              cells={cs.map((c, i) => (
                <p key={i} className="text-xs leading-relaxed text-slate-600">{c.match.experience_assessment || "—"}</p>
              ))}
            />
            <Row
              label="Work history"
              cells={cs.map((c, i) => (
                <ul key={i} className="space-y-2">
                  {c.resume.work_experience.slice(0, 4).map((w, j) => (
                    <li key={j} className="text-xs leading-snug">
                      <span className="font-medium text-slate-800">{w.title}</span>
                      {w.company && <span className="text-slate-500"> · {w.company}</span>}
                      {w.duration && <span className="block text-slate-400">{w.duration}</span>}
                    </li>
                  ))}
                  {c.resume.work_experience.length === 0 && <li className="text-xs text-slate-400">None listed</li>}
                </ul>
              ))}
            />
            <Row
              label="Strengths"
              cells={cs.map((c, i) => (
                <ul key={i} className="list-disc space-y-1 pl-4 text-xs text-slate-600">
                  {c.match.strengths.map((s) => (
                    <li key={s}>{s}</li>
                  ))}
                </ul>
              ))}
            />
            <Row
              label="Gaps"
              cells={cs.map((c, i) =>
                c.match.gaps.length ? (
                  <ul key={i} className="list-disc space-y-1 pl-4 text-xs text-slate-600">
                    {c.match.gaps.map((s) => (
                      <li key={s}>{s}</li>
                    ))}
                  </ul>
                ) : (
                  <span key={i} className="text-xs text-slate-400">None</span>
                ),
              )}
            />
          </Section>

          <Section title="Project experience" cols={cols}>
            <Row
              label="Projects"
              cells={cs.map((c, i) => (
                <div key={i}>
                  <p className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-slate-400">{c.resume.projects.length} listed</p>
                  <ul className="list-disc space-y-1.5 pl-4 text-xs leading-snug text-slate-600">
                    {c.resume.projects.slice(0, 5).map((p) => (
                      <li key={p}>{p}</li>
                    ))}
                  </ul>
                  {c.resume.projects.length === 0 && <span className="text-xs text-slate-400">None listed</span>}
                </div>
              ))}
            />
          </Section>
        </tbody>
      </table>
    </div>
  );
}
