import {
  BookOpenCheck,
  Check,
  FileText,
  Gauge,
  Layers,
  LoaderCircle,
  MessageSquareText,
  Scale,
  ScanSearch,
  ShieldCheck,
  Sparkles,
  Target,
  Wand2,
} from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useMemo, useRef, useState } from "react";
import { createRuleSet, deleteRuleSet, getPolicy, previewPolicy, savePolicy, updateRuleSet } from "../api";
import { EASE, cn } from "../lib/format";
import type { IgnoreFactor, Priority, RuleSet, ScoringRules, ScreeningPolicy } from "../types";
import { AnimatedNumber, Card, ChipToggles, ChoiceGrid, Field, PhraseList, Segmented, Slider, SwitchRow } from "./settings/controls";
import RuleSetsPanel from "./settings/RuleSetsPanel";
import { useToast } from "./Toast";

// ---------------------------------------------------------------- defaults, presets, copy

const DEFAULT_SCORING: ScoringRules = {
  weight_skills: 45,
  weight_experience: 30,
  weight_must_haves: 15,
  weight_education: 10,
  strong_min: 80,
  shortlist_min: 65,
  maybe_min: 45,
  nice_bonus_max: 5,
  partial_credit_pct: 50,
  enforce_must_have_caps: true,
  enforce_core_skills_cap: true,
  discount_unrelated_years: true,
  penalize_below_seniority: true,
  borderline_margin: 3,
};

const DEFAULTS: ScreeningPolicy = {
  strictness: "balanced",
  credit_related_skills: true,
  education: "default",
  thoroughness: "standard",
  priorities: [],
  ignore: [],
  custom_criteria: [],
  custom_restrictions: [],
  scoring: DEFAULT_SCORING,
  report_tone: "concise",
  report_audience: "hr",
  report_language: "English",
  question_mix: "balanced",
  question_difficulty: "standard",
};

const PRESETS: { id: string; name: string; note: string; emoji: string; policy: ScreeningPolicy }[] = [
  { id: "balanced", name: "Balanced", note: "The standard rules", emoji: "⚖️", policy: DEFAULTS },
  {
    id: "fast",
    name: "Fast shortlist",
    note: "Wide net, quick pass",
    emoji: "⚡",
    policy: {
      ...DEFAULTS,
      strictness: "lenient",
      thoroughness: "fast",
      scoring: { ...DEFAULT_SCORING, strong_min: 75, shortlist_min: 58, maybe_min: 40, enforce_core_skills_cap: false },
    },
  },
  {
    id: "senior",
    name: "Senior hire",
    note: "Strict, deep checks",
    emoji: "🎯",
    policy: {
      ...DEFAULTS,
      strictness: "strict",
      thoroughness: "thorough",
      priorities: ["hands_on_depth", "leadership", "recent_work"],
      report_tone: "detailed",
      report_audience: "hiring_manager",
      question_difficulty: "harder",
      scoring: { ...DEFAULT_SCORING, weight_skills: 40, weight_experience: 40, weight_must_haves: 15, weight_education: 5, strong_min: 85, shortlist_min: 72, maybe_min: 55 },
    },
  },
  {
    id: "fresher",
    name: "Fresher / campus",
    note: "Potential over years",
    emoji: "🎓",
    policy: {
      ...DEFAULTS,
      strictness: "lenient",
      education: "degree_required",
      priorities: ["projects"],
      ignore: ["job_hopping", "employment_gaps"],
      question_difficulty: "easier",
      scoring: { ...DEFAULT_SCORING, weight_skills: 40, weight_experience: 10, weight_must_haves: 20, weight_education: 30, discount_unrelated_years: false, penalize_below_seniority: false },
    },
  },
  {
    id: "fair",
    name: "Skills-first",
    note: "Ignore background noise",
    emoji: "🧭",
    policy: {
      ...DEFAULTS,
      priorities: ["hands_on_depth", "projects"],
      ignore: ["college_prestige", "location", "employment_gaps", "job_hopping"],
      custom_restrictions: ["Judge only skills and work shown in the resume"],
      scoring: { ...DEFAULT_SCORING, weight_education: 0, weight_skills: 55, weight_experience: 30, weight_must_haves: 15 },
    },
  },
];

const IGNORE_OPTIONS: { key: IgnoreFactor; label: string }[] = [
  { key: "employment_gaps", label: "Gaps between jobs" },
  { key: "job_hopping", label: "Frequent job changes" },
  { key: "college_prestige", label: "College ranking" },
  { key: "location", label: "Candidate location" },
  { key: "certifications", label: "Certifications" },
];
const PRIORITY_OPTIONS: { key: Priority; label: string }[] = [
  { key: "hands_on_depth", label: "Hands-on depth" },
  { key: "recent_work", label: "Recent work" },
  { key: "leadership", label: "Leadership" },
  { key: "projects", label: "Real projects" },
  { key: "domain_experience", label: "Same domain" },
];
const LANGUAGES: ScreeningPolicy["report_language"][] = ["English", "Hindi", "Marathi", "Spanish", "French", "German"];
const CRITERIA_IDEAS = ["Has led a team", "Worked at a product company", "Has shipped to production", "Open-source contributions"];
const RESTRICTION_IDEAS = ["Never reject only for a short resume", "Don't penalize career breaks", "Treat freelance work as real experience"];
const STRICT_NOTE: Record<ScreeningPolicy["strictness"], string> = {
  lenient: "Close equivalents count. Good for hard-to-fill roles or wide shortlists.",
  balanced: "Clear evidence earns a match; related work earns partial credit. The default.",
  strict: "Only explicit, hands-on evidence counts. Good for senior roles with a long queue.",
};
const THOROUGH_NOTE: Record<ScreeningPolicy["thoroughness"], string> = {
  fast: "One AI pass per resume. Quickest and cheapest.",
  standard: "The configured number of passes.",
  thorough: "Three passes per resume, the median verdict wins. Most consistent.",
};
const STRICT_FILL = { lenient: "28%", balanced: "62%", strict: "96%" } as const;

const SECTIONS: { id: string; label: string; icon: typeof Target; keys: (keyof ScreeningPolicy)[] }[] = [
  { id: "judging", label: "Judging", icon: Target, keys: ["strictness", "credit_related_skills", "education", "thoroughness", "priorities", "ignore"] },
  { id: "scoring", label: "Score weights", icon: Scale, keys: [] },
  { id: "decisions", label: "Decisions", icon: Gauge, keys: [] },
  { id: "criteria", label: "Your criteria", icon: BookOpenCheck, keys: ["custom_criteria", "custom_restrictions"] },
  { id: "output", label: "Output", icon: FileText, keys: ["report_tone", "report_audience", "report_language", "question_mix", "question_difficulty"] },
];

const WEIGHT_PARTS = [
  { key: "weight_skills", label: "Required skills", color: "#7c3aed" },
  { key: "weight_experience", label: "Experience", color: "#0ea5e9" },
  { key: "weight_must_haves", label: "Must-haves", color: "#f59e0b" },
  { key: "weight_education", label: "Education", color: "#10b981" },
] as const;

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

function countChanges(a: ScreeningPolicy, b: ScreeningPolicy): number {
  let n = 0;
  for (const k of Object.keys(a) as (keyof ScreeningPolicy)[]) {
    if (k === "scoring") {
      for (const sk of Object.keys(a.scoring) as (keyof ScoringRules)[]) if (a.scoring[sk] !== b.scoring[sk]) n++;
    } else if (!same(a[k], b[k])) n++;
  }
  return n;
}

function recommendationFor(score: number, r: ScoringRules): { label: string; color: string } {
  if (score >= r.strong_min) return { label: "Strong shortlist", color: "#10b981" };
  if (score >= r.shortlist_min) return { label: "Shortlist", color: "#6366f1" };
  if (score >= r.maybe_min) return { label: "Maybe", color: "#f59e0b" };
  return { label: "Reject", color: "#f43f5e" };
}

// ---------------------------------------------------------------- visuals

/** Stacked bar showing each part's share of the score; segments glide as sliders move. */
function WeightBar({ r }: { r: ScoringRules }) {
  const total = WEIGHT_PARTS.reduce((s, p) => s + r[p.key], 0) || 1;
  return (
    <div>
      <div className="flex h-4 overflow-hidden rounded-full bg-slate-100" role="img" aria-label="Share of the score by part">
        {WEIGHT_PARTS.map((p) => (
          <motion.div key={p.key} animate={{ width: `${(100 * r[p.key]) / total}%` }} transition={{ type: "spring", stiffness: 170, damping: 24 }} style={{ background: p.color }} />
        ))}
      </div>
      <ul className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-xs text-slate-600 sm:grid-cols-4">
        {WEIGHT_PARTS.map((p) => (
          <li key={p.key} className="flex items-center gap-1.5">
            <span className="size-2.5 rounded-full" style={{ background: p.color }} aria-hidden />
            {p.label} <b className="ml-auto text-ink sm:ml-1"><AnimatedNumber value={Math.round((100 * r[p.key]) / total)} suffix="%" /></b>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** 0-100 track coloured by recommendation zones, with a marker for a sample score. */
function BandBar({ r, sample }: { r: ScoringRules; sample: number }) {
  const zones = [
    { label: "Reject", from: 0, to: r.maybe_min, color: "#f43f5e" },
    { label: "Maybe", from: r.maybe_min, to: r.shortlist_min, color: "#f59e0b" },
    { label: "Shortlist", from: r.shortlist_min, to: r.strong_min, color: "#6366f1" },
    { label: "Strong", from: r.strong_min, to: 100, color: "#10b981" },
  ];
  return (
    <div className="pt-6">
      <div className="relative">
        <div className="flex h-4 overflow-hidden rounded-full">
          {zones.map((z) => (
            <motion.div key={z.label} animate={{ width: `${z.to - z.from}%` }} transition={{ type: "spring", stiffness: 170, damping: 24 }} style={{ background: z.color }} title={`${z.label} ${z.from}-${z.to}`} />
          ))}
        </div>
        <motion.div
          aria-hidden
          animate={{ left: `${sample}%` }}
          transition={{ type: "spring", stiffness: 260, damping: 26 }}
          className="absolute -top-6 -translate-x-1/2"
        >
          <div className="rounded-md bg-ink px-1.5 py-0.5 text-[11px] font-bold text-white">{sample}</div>
          <div className="mx-auto h-8 w-0.5 bg-ink" />
        </motion.div>
      </div>
      <ul className="mt-2 flex justify-between text-[11px] text-slate-500">
        {zones.map((z) => (
          <li key={z.label} style={{ width: `${z.to - z.from}%` }} className="truncate text-center">
            {z.to - z.from >= 9 ? z.label : ""}
          </li>
        ))}
      </ul>
    </div>
  );
}

// ---------------------------------------------------------------- page

interface Props {
  ruleSets: RuleSet[];
  /** Called with the new list whenever a rule set is created, updated or deleted */
  onRuleSetsChange: (next: RuleSet[]) => void;
}

export default function SettingsView({ ruleSets, onRuleSetsChange }: Props) {
  const notify = useToast();
  const [saved, setSaved] = useState<ScreeningPolicy | null>(null);
  const [draft, setDraft] = useState<ScreeningPolicy>(DEFAULTS);
  const [summary, setSummary] = useState<string[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [justSaved, setJustSaved] = useState(false);
  const [sample, setSample] = useState(70);
  const [active, setActive] = useState("presets");
  const [flash, setFlash] = useState<string | null>(null);
  // When set, the editor below edits that saved rule set instead of the default AI rules.
  const [editingId, setEditingId] = useState<string | null>(null);
  const [setBusy, setSetBusy] = useState(false);
  const editing = ruleSets.find((r) => r.id === editingId) ?? null;

  useEffect(() => {
    getPolicy()
      .then((v) => {
        setSaved(v.policy);
        setDraft(v.policy);
        setSummary(v.summary);
      })
      .catch((e: Error) => setLoadError(e.message));
  }, []);

  const base = editing ? editing.policy : saved;
  const changes = base ? countChanges(base, draft) : 0;
  const dirty = changes > 0;
  const customised = !same(draft, DEFAULTS);
  const activePreset = PRESETS.find((p) => same(p.policy, draft))?.id;

  // live plain-English preview of the unsaved settings (debounced, cancellable)
  const seq = useRef(0);
  useEffect(() => {
    if (!saved) return;
    const mine = ++seq.current;
    const ctl = new AbortController();
    const t = window.setTimeout(() => {
      previewPolicy(draft, ctl.signal)
        .then((v) => {
          if (mine !== seq.current) return;
          setSummary(v.summary);
          setFormError(null);
        })
        .catch((e: Error) => {
          if (mine === seq.current && e.name !== "AbortError") setFormError(e.message);
        });
    }, 300);
    return () => {
      window.clearTimeout(t);
      ctl.abort();
    };
  }, [draft, saved]);

  // scroll-spy for the section tabs
  useEffect(() => {
    if (!saved) return;
    const els = Array.from(document.querySelectorAll<HTMLElement>("[data-section]"));
    const io = new IntersectionObserver(
      (entries) => {
        const hit = entries.filter((e) => e.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)[0];
        if (hit) setActive(hit.target.id);
      },
      { rootMargin: "-25% 0px -60% 0px" },
    );
    els.forEach((el) => io.observe(el));
    return () => io.disconnect();
  }, [saved]);

  const set = <K extends keyof ScreeningPolicy>(k: K, v: ScreeningPolicy[K]) => setDraft((d) => ({ ...d, [k]: v }));
  const setScoring = <K extends keyof ScoringRules>(k: K, v: ScoringRules[K]) => setDraft((d) => ({ ...d, scoring: { ...d.scoring, [k]: v } }));
  const resetKeys = (keys: (keyof ScreeningPolicy)[], scoringKeys?: (keyof ScoringRules)[]) =>
    setDraft((d) => {
      const next = { ...d } as Record<string, unknown>;
      for (const k of keys) next[k] = DEFAULTS[k];
      if (scoringKeys) next.scoring = { ...d.scoring, ...Object.fromEntries(scoringKeys.map((k) => [k, DEFAULT_SCORING[k]])) };
      return next as unknown as ScreeningPolicy;
    });

  const WEIGHT_KEYS: (keyof ScoringRules)[] = ["weight_skills", "weight_experience", "weight_must_haves", "weight_education", "nice_bonus_max", "partial_credit_pct", "enforce_must_have_caps", "enforce_core_skills_cap", "discount_unrelated_years", "penalize_below_seniority"];
  const CUT_KEYS: (keyof ScoringRules)[] = ["strong_min", "shortlist_min", "maybe_min", "borderline_margin"];
  const modified = (keys: (keyof ScreeningPolicy)[], sk?: (keyof ScoringRules)[]) =>
    keys.some((k) => !same(draft[k], DEFAULTS[k])) || (sk ?? []).some((k) => draft.scoring[k] !== DEFAULT_SCORING[k]);

  const applyPreset = (id: string) => {
    const p = PRESETS.find((x) => x.id === id);
    if (!p) return;
    setDraft(p.policy);
    setFlash(id);
    window.setTimeout(() => setFlash(null), 900);
  };

  const confirmLeave = () => !dirty || window.confirm("You have unsaved changes. Discard them?");

  const openRuleSet = (rs: RuleSet) => {
    if (rs.id === editingId || !confirmLeave()) return;
    setEditingId(rs.id);
    setDraft(rs.policy);
    setFormError(null);
  };

  const stopEditing = () => {
    if (!saved || !confirmLeave()) return;
    setEditingId(null);
    setDraft(saved);
    setFormError(null);
  };

  const saveNewRuleSet = async (name: string) => {
    setSetBusy(true);
    try {
      const rs = await createRuleSet(name, draft);
      onRuleSetsChange([...ruleSets, rs].sort((a, b) => a.name.localeCompare(b.name)));
      setEditingId(rs.id);
      setDraft(rs.policy);
      setFormError(null);
      notify({ kind: "success", title: "Rule set saved", body: `Pick "${rs.name}" when you start a screening.` });
      return true;
    } catch (e) {
      notify({ kind: "error", title: "Couldn't save the rule set", body: (e as Error).message });
      return false;
    } finally {
      setSetBusy(false);
    }
  };

  const removeRuleSet = async (rs: RuleSet) => {
    setSetBusy(true);
    try {
      await deleteRuleSet(rs.id);
      onRuleSetsChange(ruleSets.filter((r) => r.id !== rs.id));
      setEditingId(null);
      if (saved) setDraft(saved);
      notify({ kind: "success", title: "Rule set deleted", body: "Screenings already started keep the rules they began with." });
    } catch (e) {
      notify({ kind: "error", title: "Couldn't delete the rule set", body: (e as Error).message });
    } finally {
      setSetBusy(false);
    }
  };

  const save = async () => {
    setSaving(true);
    try {
      if (editing) {
        const rs = await updateRuleSet(editing.id, editing.name, draft);
        onRuleSetsChange(ruleSets.map((r) => (r.id === rs.id ? rs : r)));
        setDraft(rs.policy);
        setFormError(null);
        setJustSaved(true);
        window.setTimeout(() => setJustSaved(false), 2400);
        notify({ kind: "success", title: `"${rs.name}" updated`, body: "New screenings that use it will follow these settings." });
        return;
      }
      const v = await savePolicy(draft);
      setSaved(v.policy);
      setDraft(v.policy);
      setSummary(v.summary);
      setFormError(null);
      setJustSaved(true);
      window.setTimeout(() => setJustSaved(false), 2400);
      notify({ kind: "success", title: "AI rules saved", body: "New screenings will follow these settings." });
    } catch (e) {
      setFormError((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const goTo = (id: string) => {
    setActive(id);
    document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  const rec = useMemo(() => recommendationFor(sample, draft.scoring), [sample, draft.scoring]);
  const sc = draft.scoring;

  if (loadError)
    return (
      <div className="mx-auto max-w-3xl px-4 pt-10 text-center text-slate-600" role="alert">
        Couldn't load the AI rules: {loadError}
      </div>
    );
  if (!saved)
    return (
      <div className="mx-auto max-w-6xl space-y-3 px-4 pt-10 sm:px-6" aria-busy="true" aria-label="Loading AI rules">
        {[0, 1, 2].map((i) => (
          <div key={i} className="relative h-32 overflow-hidden rounded-3xl bg-white/60">
            <span className="shimmer absolute inset-0" />
          </div>
        ))}
      </div>
    );

  return (
    <div className="mx-auto max-w-6xl px-4 pb-36 pt-6 sm:px-6 sm:pt-10">
      <motion.div initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.5, ease: EASE }}>
        <p className="text-xs font-semibold uppercase tracking-widest text-violet-600">Screening rules</p>
        <h1 className="mt-1 font-display text-3xl font-semibold tracking-tight sm:text-4xl">
          You decide how the AI <span className="text-gradient">screens</span>
        </h1>
        <p className="mt-2 max-w-2xl text-sm text-slate-600">
          Start from a preset or fine-tune everything: how strict the AI is, what counts in the score, where the
          shortlist line sits, and your own criteria. No prompts to write. Changes apply to new screenings.
        </p>
      </motion.div>

      {/* presets */}
      <section id="presets" data-section aria-label="Presets" className="mt-6 scroll-mt-36">
        <div className="flex gap-3 overflow-x-auto pb-2 [scrollbar-width:thin]">
          {PRESETS.map((p, i) => {
            const on = activePreset === p.id;
            return (
              <motion.button
                key={p.id}
                type="button"
                onClick={() => applyPreset(p.id)}
                aria-pressed={on}
                initial={{ opacity: 0, y: 20, scale: 0.95 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                transition={{ delay: 0.08 * i, type: "spring", stiffness: 300, damping: 22 }}
                whileHover={{ y: -4 }}
                whileTap={{ scale: 0.96 }}
                className={cn(
                  "relative w-40 shrink-0 rounded-2xl border p-3 text-left transition-colors",
                  on ? "border-transparent bg-white shadow-lg shadow-violet-500/15" : "border-slate-200 bg-white/70 hover:border-violet-300",
                )}
              >
                {on && <motion.span layoutId="preset-ring" className="absolute inset-0 rounded-2xl ring-2 ring-violet-500" transition={{ type: "spring", stiffness: 400, damping: 32 }} />}
                <motion.span animate={flash === p.id ? { rotate: [0, -15, 15, 0], scale: [1, 1.4, 1] } : {}} className="inline-block text-2xl">
                  {p.emoji}
                </motion.span>
                <p className="mt-1 text-sm font-semibold">{p.name}</p>
                <p className="text-xs text-slate-500">{p.note}</p>
                {on && (
                  <motion.span initial={{ scale: 0 }} animate={{ scale: 1 }} className="absolute right-2 top-2 grid size-5 place-items-center rounded-full bg-violet-600 text-white">
                    <Check className="size-3" aria-hidden />
                  </motion.span>
                )}
              </motion.button>
            );
          })}
        </div>
      </section>

      <RuleSetsPanel
        ruleSets={ruleSets}
        editingId={editing ? editing.id : null}
        busy={setBusy}
        onEdit={openRuleSet}
        onStopEditing={stopEditing}
        onSaveNew={saveNewRuleSet}
        onDelete={removeRuleSet}
      />

      {/* section tabs */}
      <nav aria-label="Sections" className="sticky top-[68px] z-30 -mx-4 mt-4 overflow-x-auto bg-canvas/70 px-4 py-2 backdrop-blur-md sm:mx-0 sm:rounded-full sm:px-2">
        <ul className="flex gap-1">
          {SECTIONS.map(({ id, label, icon: Icon }) => (
            <li key={id}>
              <button
                type="button"
                onClick={() => goTo(id)}
                aria-current={active === id ? "true" : undefined}
                className={cn("relative flex items-center gap-1.5 whitespace-nowrap rounded-full px-3.5 py-1.5 text-sm font-medium transition-colors", active === id ? "text-white" : "text-slate-600 hover:text-ink")}
              >
                {active === id && <motion.span layoutId="settings-tab" className="absolute inset-0 -z-10 rounded-full bg-ink" transition={{ type: "spring", stiffness: 500, damping: 36 }} />}
                <Icon className="size-4" aria-hidden />
                {label}
              </button>
            </li>
          ))}
        </ul>
      </nav>

      <div className="mt-4 grid gap-6 lg:grid-cols-[1fr_330px]">
        <div className="space-y-5">
          {/* ---------------- judging */}
          <Card id="judging" icon={Target} title="How the AI judges" hint="Evidence, education and the consistency of each verdict." modified={modified(SECTIONS[0].keys)} onReset={() => resetKeys(SECTIONS[0].keys)}>
            <Field label="Strictness" hint="How much evidence counts as a match.">
              <Segmented label="Strictness" value={draft.strictness} onChange={(v) => set("strictness", v)} options={[["lenient", "Lenient"], ["balanced", "Balanced"], ["strict", "Strict"]]} />
              <div className="mt-3 h-2 overflow-hidden rounded-full bg-slate-100" aria-hidden>
                <motion.div className="h-full rounded-full bg-gradient-to-r from-sky-400 via-violet-500 to-rose-500" animate={{ width: STRICT_FILL[draft.strictness] }} transition={{ type: "spring", stiffness: 160, damping: 22 }} />
              </div>
              <AnimatePresence mode="wait" initial={false}>
                <motion.p key={draft.strictness} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -6 }} transition={{ duration: 0.18 }} className="mt-2 text-sm text-slate-600">
                  {STRICT_NOTE[draft.strictness]}
                </motion.p>
              </AnimatePresence>
            </Field>
            <SwitchRow title="Give credit for similar tools" hint="e.g. GCP experience counts partly toward AWS." checked={draft.credit_related_skills} onChange={(v) => set("credit_related_skills", v)} />
            <Field label="Education rule" hint="What to do when the job names a degree.">
              <Segmented label="Education rule" value={draft.education} onChange={(v) => set("education", v)} options={[["flexible", "Experience can replace"], ["default", "Standard"], ["degree_required", "Degree required"]]} />
            </Field>
            <Field label="Thoroughness" hint="More passes give more consistent verdicts, but take longer and cost more.">
              <Segmented label="Thoroughness" value={draft.thoroughness} onChange={(v) => set("thoroughness", v)} options={[["fast", "Fast"], ["standard", "Standard"], ["thorough", "Thorough"]]} />
              <AnimatePresence mode="wait" initial={false}>
                <motion.p key={draft.thoroughness} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} transition={{ duration: 0.18 }} className="mt-2 text-xs text-slate-500">
                  {THOROUGH_NOTE[draft.thoroughness]}
                </motion.p>
              </AnimatePresence>
            </Field>
            <Field label="Give extra weight to" hint="Pick what matters most for the roles you hire.">
              <ChipToggles label="Priorities" options={PRIORITY_OPTIONS} value={draft.priorities} onChange={(v) => set("priorities", v)} />
            </Field>
            <Field label="Don't let these affect the result" hint="Switch on anything the AI should ignore.">
              <ChipToggles label="Ignored factors" options={IGNORE_OPTIONS} value={draft.ignore} onChange={(v) => set("ignore", v)} />
              <p className="mt-3 flex items-start gap-1.5 text-xs text-slate-500">
                <ShieldCheck className="mt-0.5 size-3.5 shrink-0 text-emerald-600" aria-hidden />
                Name, gender, age, religion, ethnicity and similar traits are always ignored, and can't be turned on.
              </p>
            </Field>
          </Card>

          {/* ---------------- score weights */}
          <Card id="scoring" icon={Scale} title="What counts in the score" hint="Set how much each part is worth. Parts are re-balanced to 100%." modified={modified([], WEIGHT_KEYS)} onReset={() => resetKeys([], WEIGHT_KEYS)}>
            <WeightBar r={sc} />
            <div className="grid gap-5 sm:grid-cols-2">
              {WEIGHT_PARTS.map((p) => (
                <Slider key={p.key} label={p.label} value={sc[p.key]} min={0} max={100} color={p.color} onChange={(v) => setScoring(p.key, v)} />
              ))}
            </div>
            <div className="grid gap-5 sm:grid-cols-2">
              <Slider label="Credit for a partly met requirement" hint="50% means half credit." value={sc.partial_credit_pct} min={0} max={90} suffix="%" onChange={(v) => setScoring("partial_credit_pct", v)} />
              <Slider label="Bonus for nice-to-have skills" hint="Extra points, up to this many." value={sc.nice_bonus_max} min={0} max={15} suffix=" pts" onChange={(v) => setScoring("nice_bonus_max", v)} />
            </div>
            <SwitchRow title="Cap the score when a must-have is missing" hint="A candidate missing a must-have can't reach Shortlist." checked={sc.enforce_must_have_caps} onChange={(v) => setScoring("enforce_must_have_caps", v)} />
            <SwitchRow title="Cap the score when almost no required skill is found" hint="Stops lucky experience scores from hiding a skills gap." checked={sc.enforce_core_skills_cap} onChange={(v) => setScoring("enforce_core_skills_cap", v)} />
            <SwitchRow title="Count unrelated years for less" hint="Ten years as a chef aren't ten years of engineering." checked={sc.discount_unrelated_years} onChange={(v) => setScoring("discount_unrelated_years", v)} />
            <SwitchRow title="Lower the score when below the role's seniority" hint="Turn off for hiring people who will grow into the role." checked={sc.penalize_below_seniority} onChange={(v) => setScoring("penalize_below_seniority", v)} />
          </Card>

          {/* ---------------- decisions */}
          <Card id="decisions" icon={Gauge} title="Where the lines are" hint="The lowest score for each recommendation." modified={modified([], CUT_KEYS)} onReset={() => resetKeys([], CUT_KEYS)}>
            <BandBar r={sc} sample={sample} />
            <div className="grid gap-5 sm:grid-cols-3">
              <Slider label="Strong shortlist" value={sc.strong_min} min={Math.min(sc.shortlist_min + 1, 100)} max={100} color="#10b981" onChange={(v) => setScoring("strong_min", v)} />
              <Slider label="Shortlist" value={sc.shortlist_min} min={Math.min(sc.maybe_min + 1, 99)} max={Math.max(sc.strong_min - 1, sc.maybe_min + 1)} color="#6366f1" onChange={(v) => setScoring("shortlist_min", v)} />
              <Slider label="Maybe" value={sc.maybe_min} min={1} max={Math.max(sc.shortlist_min - 1, 1)} color="#f59e0b" onChange={(v) => setScoring("maybe_min", v)} />
            </div>
            <div className="rounded-2xl bg-slate-50 p-4">
              <div className="flex items-center justify-between gap-3">
                <label htmlFor="sample" className="flex items-center gap-2 text-sm font-medium">
                  <Wand2 className="size-4 text-violet-600" aria-hidden /> Try a score
                </label>
                <AnimatePresence mode="wait" initial={false}>
                  <motion.span key={rec.label} initial={{ opacity: 0, scale: 0.7, y: 6 }} animate={{ opacity: 1, scale: 1, y: 0 }} exit={{ opacity: 0, scale: 0.7 }} transition={{ type: "spring", stiffness: 500, damping: 26 }} className="rounded-full px-3 py-1 text-sm font-semibold text-white" style={{ background: rec.color }}>
                    {rec.label}
                  </motion.span>
                </AnimatePresence>
              </div>
              <input id="sample" type="range" min={0} max={100} value={sample} onChange={(e) => setSample(Number(e.target.value))} className="range mt-3 h-2 w-full cursor-pointer appearance-none rounded-full bg-slate-200" />
            </div>
            <Slider label="Flag for human review when within" hint="Results this close to a line are marked 'borderline'." value={sc.borderline_margin} min={0} max={10} suffix=" pts" onChange={(v) => setScoring("borderline_margin", v)} />
          </Card>

          {/* ---------------- criteria */}
          <Card id="criteria" icon={BookOpenCheck} title="Your own criteria" hint="Plain sentences. The AI lists a missing criterion as a gap." modified={modified(SECTIONS[3].keys)} onReset={() => resetKeys(SECTIONS[3].keys)}>
            <Field label="Tough criteria" hint="Things a strong candidate must show.">
              <PhraseList label="Tough criteria" placeholder="e.g. Has managed a team of 5+" items={draft.custom_criteria} ideas={CRITERIA_IDEAS} tone="violet" onChange={(v) => set("custom_criteria", v)} />
            </Field>
            <Field label="Restrictions" hint="Rules the AI must follow while screening.">
              <PhraseList label="Restrictions" placeholder="e.g. Don't penalize career breaks" items={draft.custom_restrictions} ideas={RESTRICTION_IDEAS} tone="amber" onChange={(v) => set("custom_restrictions", v)} />
            </Field>
          </Card>

          {/* ---------------- output */}
          <Card id="output" icon={Layers} title="Reports and interview questions" hint="How the written output reads." modified={modified(SECTIONS[4].keys)} onReset={() => resetKeys(SECTIONS[4].keys)}>
            <Field label="Report length">
              <Segmented label="Report length" value={draft.report_tone} onChange={(v) => set("report_tone", v)} options={[["concise", "Short"], ["detailed", "Detailed"]]} />
            </Field>
            <Field label="Written for">
              <Segmented label="Report audience" value={draft.report_audience} onChange={(v) => set("report_audience", v)} options={[["hr", "HR team"], ["hiring_manager", "Hiring manager"]]} />
            </Field>
            <Field label="Language" hint="Applies to reports and interview questions.">
              <ChoiceGrid label="Language" options={LANGUAGES} value={draft.report_language} onChange={(v) => set("report_language", v)} />
            </Field>
            <Field label="Question style">
              <Segmented label="Question style" value={draft.question_mix} onChange={(v) => set("question_mix", v)} options={[["technical", "Technical"], ["balanced", "Balanced"], ["behavioral", "Behavioral"]]} />
            </Field>
            <Field label="Question difficulty">
              <Segmented label="Question difficulty" value={draft.question_difficulty} onChange={(v) => set("question_difficulty", v)} options={[["easier", "Easier"], ["standard", "Standard"], ["harder", "Harder"]]} />
            </Field>
          </Card>

          <AnimatePresence>
            {customised && (
              <motion.div initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: "auto" }} exit={{ opacity: 0, height: 0 }} className="flex justify-center overflow-hidden">
                <button type="button" onClick={() => applyPreset("balanced")} className="btn-ghost text-slate-500">
                  <ScanSearch className="size-4" aria-hidden /> Reset everything to defaults
                </button>
              </motion.div>
            )}
          </AnimatePresence>
        </div>

        <aside className="lg:sticky lg:top-36 lg:max-h-[calc(100vh-10rem)] lg:self-start lg:overflow-y-auto" aria-label="Summary of your settings">
          <motion.div initial={{ opacity: 0, x: 18 }} animate={{ opacity: 1, x: 0 }} transition={{ duration: 0.5, ease: EASE, delay: 0.2 }} className="glass rounded-3xl p-5">
            <p className="flex items-center gap-2 text-sm font-semibold">
              <Sparkles className="size-4 text-violet-600" aria-hidden /> How the AI will behave
            </p>
            <ul className="mt-3 space-y-2 text-sm text-slate-700" aria-live="polite">
              <AnimatePresence initial={false} mode="popLayout">
                {summary.map((line) => (
                  <motion.li key={line} layout initial={{ opacity: 0, x: 14, backgroundColor: "rgb(237 233 254)" }} animate={{ opacity: 1, x: 0, backgroundColor: "rgba(237,233,254,0)" }} exit={{ opacity: 0, x: -14 }} transition={{ duration: 0.5, ease: EASE }} className="flex gap-2 rounded-lg">
                    <MessageSquareText className="mt-0.5 size-3.5 shrink-0 text-violet-500" aria-hidden />
                    <span className="break-words">{line}</span>
                  </motion.li>
                ))}
              </AnimatePresence>
            </ul>
            <p className="mt-4 border-t border-slate-100 pt-3 text-xs text-slate-500">
              Every claim is still checked against the resume, and protected traits are never used. Applies to new
              screenings only.
            </p>
          </motion.div>
        </aside>
      </div>

      <AnimatePresence>
        {(dirty || justSaved || formError) && (
          <motion.div
            initial={{ y: 90, opacity: 0, scale: 0.95 }}
            animate={{ y: 0, opacity: 1, scale: 1 }}
            exit={{ y: 90, opacity: 0 }}
            transition={{ type: "spring", stiffness: 380, damping: 30 }}
            className="fixed inset-x-3 bottom-4 z-40 mx-auto flex max-w-2xl flex-wrap items-center gap-3 rounded-full border border-slate-200 bg-white/95 px-4 py-2.5 shadow-2xl backdrop-blur sm:bottom-6"
            role="region"
            aria-label="Unsaved changes"
          >
            {formError ? (
              <p role="alert" className="min-w-0 flex-1 text-sm text-rose-700">
                {formError}
              </p>
            ) : justSaved && !dirty ? (
              <p className="flex flex-1 items-center gap-2 text-sm font-medium text-emerald-700">
                <motion.span initial={{ scale: 0, rotate: -90 }} animate={{ scale: 1, rotate: 0 }} transition={{ type: "spring", stiffness: 500, damping: 14 }} className="grid size-6 place-items-center rounded-full bg-emerald-100">
                  <Check className="size-4" aria-hidden />
                </motion.span>
                {editing ? `Saved to "${editing.name}".` : "Saved. New screenings will use these rules."}
              </p>
            ) : (
              <p className="flex flex-1 items-center gap-2 text-sm text-slate-700">
                <span className="grid min-w-6 place-items-center rounded-full bg-violet-600 px-1.5 text-xs font-bold text-white">
                  <AnimatedNumber value={changes} />
                </span>
                unsaved {changes === 1 ? "change" : "changes"}
              </p>
            )}
            {dirty && (
              <>
                <button type="button" onClick={() => base && setDraft(base)} className="btn-ghost !py-1.5">
                  Discard
                </button>
                <button type="button" onClick={save} disabled={saving || !!formError} className="btn-primary !py-1.5">
                  {saving ? <LoaderCircle className="size-4 animate-spin" aria-hidden /> : <Check className="size-4" aria-hidden />}
                  {saving ? "Saving…" : editing ? "Save to rule set" : "Save rules"}
                </button>
              </>
            )}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
