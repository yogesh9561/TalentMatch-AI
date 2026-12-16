import { Check, Plus, RotateCcw, X } from "lucide-react";
import {
  AnimatePresence,
  LayoutGroup,
  motion,
  useMotionValue,
  useSpring,
  useTransform,
} from "motion/react";
import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { EASE, cn } from "../../lib/format";

/** A number that rolls to its new value. */
export function AnimatedNumber({ value, suffix = "" }: { value: number; suffix?: string }) {
  const mv = useMotionValue(value);
  const spring = useSpring(mv, { stiffness: 220, damping: 26 });
  const text = useTransform(spring, (v) => `${Math.round(v)}${suffix}`);
  useEffect(() => mv.set(value), [mv, value]);
  return <motion.span className="tabular-nums">{text}</motion.span>;
}

/** Section card: fades up when scrolled into view, lifts on hover, and offers a per-section reset. */
export function Card({
  id,
  icon: Icon,
  title,
  hint,
  children,
  modified,
  onReset,
}: {
  id: string;
  icon: typeof Check;
  title: string;
  hint: string;
  children: ReactNode;
  modified: boolean;
  onReset: () => void;
}) {
  return (
    <motion.section
      id={id}
      data-section
      initial={{ opacity: 0, y: 28 }}
      whileInView={{ opacity: 1, y: 0 }}
      viewport={{ once: true, margin: "0px 0px -80px 0px" }}
      transition={{ duration: 0.5, ease: EASE }}
      whileHover={{ y: -2 }}
      className="glass scroll-mt-36 rounded-3xl p-5 transition-shadow hover:shadow-xl hover:shadow-violet-900/5 sm:p-6"
    >
      <div className="flex items-start gap-3">
        <motion.span
          initial={{ scale: 0.5, rotate: -20 }}
          whileInView={{ scale: 1, rotate: 0 }}
          viewport={{ once: true }}
          transition={{ type: "spring", stiffness: 300, damping: 14 }}
          className="grid size-10 shrink-0 place-items-center rounded-2xl bg-gradient-to-br from-violet-500 to-indigo-500 text-white shadow-md shadow-violet-500/30"
        >
          <Icon className="size-5" aria-hidden />
        </motion.span>
        <div className="min-w-0 flex-1">
          <h2 className="flex flex-wrap items-center gap-2 text-lg font-semibold">
            {title}
            <AnimatePresence>
              {modified && (
                <motion.span
                  initial={{ opacity: 0, scale: 0.6 }}
                  animate={{ opacity: 1, scale: 1 }}
                  exit={{ opacity: 0, scale: 0.6 }}
                  className="rounded-full bg-violet-100 px-2 py-0.5 text-[11px] font-semibold text-violet-700"
                >
                  Customised
                </motion.span>
              )}
            </AnimatePresence>
          </h2>
          <p className="text-sm text-slate-500">{hint}</p>
        </div>
        <AnimatePresence>
          {modified && (
            <motion.button
              type="button"
              onClick={onReset}
              initial={{ opacity: 0, rotate: 90 }}
              animate={{ opacity: 1, rotate: 0 }}
              exit={{ opacity: 0, rotate: -90 }}
              whileHover={{ rotate: -90 }}
              className="rounded-full p-2 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              aria-label={`Reset ${title} to defaults`}
              title="Reset this section"
            >
              <RotateCcw className="size-4" aria-hidden />
            </motion.button>
          )}
        </AnimatePresence>
      </div>
      <div className="mt-5 space-y-5">{children}</div>
    </motion.section>
  );
}

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <div>
      <p className="text-sm font-medium">{label}</p>
      {hint && <p className="mb-2 text-xs text-slate-500">{hint}</p>}
      <div className={hint ? "" : "mt-1.5"}>{children}</div>
    </div>
  );
}

/** Radio-style segmented control with a pill that glides between options. */
export function Segmented<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: [T, string][];
  onChange: (v: T) => void;
}) {
  const id = useId();
  const onKey = (e: KeyboardEvent) => {
    const i = options.findIndex(([v]) => v === value);
    const next = e.key === "ArrowRight" || e.key === "ArrowDown" ? i + 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? i - 1 : null;
    if (next === null) return;
    e.preventDefault();
    onChange(options[(next + options.length) % options.length][0]);
  };
  return (
    <div role="radiogroup" aria-label={label} onKeyDown={onKey} className="flex flex-wrap rounded-2xl bg-slate-100 p-1 sm:flex-nowrap sm:rounded-full">
      {options.map(([v, text]) => {
        const active = v === value;
        return (
          <button
            key={v}
            type="button"
            role="radio"
            aria-checked={active}
            tabIndex={active ? 0 : -1}
            onClick={() => onChange(v)}
            className={cn(
              "relative flex-1 whitespace-nowrap rounded-full px-3 py-1.5 text-sm font-medium transition-colors",
              active ? "text-white" : "text-slate-600 hover:text-ink",
            )}
          >
            {active && (
              <motion.span
                layoutId={`seg-${id}`}
                className="absolute inset-0 rounded-full bg-ink shadow"
                transition={{ type: "spring", stiffness: 500, damping: 36 }}
              />
            )}
            <span className="relative">{text}</span>
          </button>
        );
      })}
    </div>
  );
}

export function SwitchRow({ title, hint, checked, onChange }: { title: string; hint: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <motion.div whileTap={{ scale: 0.99 }} className="flex items-center justify-between gap-4 rounded-2xl bg-slate-50 px-4 py-3">
      <div>
        <p className="text-sm font-medium">{title}</p>
        <p className="text-xs text-slate-500">{hint}</p>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={title}
        onClick={() => onChange(!checked)}
        className={cn("flex h-7 w-12 shrink-0 items-center rounded-full p-1 transition-colors duration-300", checked ? "bg-violet-600" : "bg-slate-300")}
      >
        <motion.span
          layout
          transition={{ type: "spring", stiffness: 600, damping: 30 }}
          className={cn("grid size-5 place-items-center rounded-full bg-white shadow", checked && "ml-auto")}
        >
          <AnimatePresence initial={false}>
            {checked && (
              <motion.span initial={{ scale: 0 }} animate={{ scale: 1 }} exit={{ scale: 0 }}>
                <Check className="size-3 text-violet-600" aria-hidden />
              </motion.span>
            )}
          </AnimatePresence>
        </motion.span>
      </button>
    </motion.div>
  );
}

/** Range slider with a live value bubble and a filled track. */
export function Slider({
  label,
  hint,
  value,
  min,
  max,
  suffix = "",
  onChange,
  color = "#7c3aed",
}: {
  label: string;
  hint?: string;
  value: number;
  min: number;
  max: number;
  suffix?: string;
  onChange: (v: number) => void;
  color?: string;
}) {
  const pct = ((value - min) / (max - min)) * 100;
  const id = useId();
  return (
    <div>
      <div className="flex items-baseline justify-between gap-3">
        <label htmlFor={id} className="text-sm font-medium">
          {label}
        </label>
        <motion.span key={value} initial={{ scale: 1.25 }} animate={{ scale: 1 }} className="rounded-full px-2 py-0.5 text-sm font-semibold text-white" style={{ background: color }}>
          {value}
          {suffix}
        </motion.span>
      </div>
      {hint && <p className="text-xs text-slate-500">{hint}</p>}
      <input
        id={id}
        type="range"
        min={min}
        max={max}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="range mt-2 h-2 w-full cursor-pointer appearance-none rounded-full"
        style={{ background: `linear-gradient(90deg, ${color} ${pct}%, #e2e8f0 ${pct}%)`, accentColor: color }}
      />
    </div>
  );
}

/** Multi-select chips with an animated check. */
export function ChipToggles<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: { key: T; label: string }[];
  value: T[];
  onChange: (v: T[]) => void;
}) {
  return (
    <div className="flex flex-wrap gap-2" role="group" aria-label={label}>
      {options.map(({ key, label: text }) => {
        const on = value.includes(key);
        return (
          <motion.button
            key={key}
            type="button"
            aria-pressed={on}
            whileTap={{ scale: 0.92 }}
            whileHover={{ y: -1 }}
            onClick={() => onChange(on ? value.filter((k) => k !== key) : [...value, key])}
            className={cn(
              "flex items-center gap-1.5 rounded-full border px-3.5 py-1.5 text-sm font-medium transition-colors duration-300",
              on ? "border-violet-600 bg-violet-600 text-white shadow-md shadow-violet-500/25" : "border-slate-200 bg-white text-slate-700 hover:border-violet-300",
            )}
          >
            <AnimatePresence initial={false}>
              {on && (
                <motion.span initial={{ width: 0, opacity: 0 }} animate={{ width: 16, opacity: 1 }} exit={{ width: 0, opacity: 0 }} className="overflow-hidden">
                  <Check className="size-4" aria-hidden />
                </motion.span>
              )}
            </AnimatePresence>
            {text}
          </motion.button>
        );
      })}
    </div>
  );
}

/** Single-choice grid of tiles (a highlight glides to the chosen one). */
export function ChoiceGrid<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: T[];
  value: T;
  onChange: (v: T) => void;
}) {
  const id = useId();
  return (
    <div role="radiogroup" aria-label={label} className="grid grid-cols-2 gap-2 sm:grid-cols-3">
      {options.map((o) => {
        const active = o === value;
        return (
          <button
            key={o}
            type="button"
            role="radio"
            aria-checked={active}
            onClick={() => onChange(o)}
            className={cn("relative rounded-xl border px-3 py-2 text-sm font-medium transition-colors", active ? "border-transparent text-white" : "border-slate-200 bg-white text-slate-700 hover:border-violet-300")}
          >
            {active && <motion.span layoutId={`choice-${id}`} className="absolute inset-0 rounded-xl bg-gradient-to-r from-violet-600 to-indigo-500" transition={{ type: "spring", stiffness: 420, damping: 34 }} />}
            <span className="relative">{o}</span>
          </button>
        );
      })}
    </div>
  );
}

/** Add-and-remove list of short sentences. Chips pop in and collapse out. */
export function PhraseList({
  label,
  placeholder,
  items,
  ideas,
  tone,
  onChange,
}: {
  label: string;
  placeholder: string;
  items: string[];
  ideas: string[];
  tone: "violet" | "amber";
  onChange: (items: string[]) => void;
}) {
  const [draft, setDraft] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const inputId = useId();
  const add = (text: string) => {
    const t = text.replace(/\s+/g, " ").trim().slice(0, 200);
    if (!t || items.length >= 10 || items.some((i) => i.toLowerCase() === t.toLowerCase())) return;
    onChange([...items, t]);
    setDraft("");
    inputRef.current?.focus();
  };
  const chip = tone === "violet" ? "bg-violet-50 text-violet-800 ring-violet-200" : "bg-amber-50 text-amber-900 ring-amber-200";
  return (
    <div>
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          add(draft);
        }}
      >
        <label className="sr-only" htmlFor={inputId}>
          {label}
        </label>
        <input
          id={inputId}
          ref={inputRef}
          value={draft}
          maxLength={200}
          onChange={(e) => setDraft(e.target.value)}
          placeholder={placeholder}
          className="min-w-0 flex-1 rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm focus:border-violet-400"
        />
        <motion.button type="submit" whileTap={{ scale: 0.9 }} disabled={!draft.trim() || items.length >= 10} className="btn-ghost !px-3" aria-label={`Add to ${label}`}>
          <Plus className="size-4" aria-hidden /> Add
        </motion.button>
      </form>
      <LayoutGroup>
        <motion.ul layout className="mt-3 flex flex-wrap gap-2" aria-label={label}>
          <AnimatePresence initial={false}>
            {items.map((t) => (
              <motion.li
                key={t}
                layout
                initial={{ opacity: 0, scale: 0.6, y: 8 }}
                animate={{ opacity: 1, scale: 1, y: 0 }}
                exit={{ opacity: 0, scale: 0.6 }}
                transition={{ type: "spring", stiffness: 500, damping: 28 }}
                className={cn("flex max-w-full items-center gap-1 rounded-full py-1 pl-3 pr-1 text-sm ring-1 ring-inset", chip)}
              >
                <span className="min-w-0 break-words">{t}</span>
                <button type="button" onClick={() => onChange(items.filter((i) => i !== t))} className="rounded-full p-1 hover:bg-black/10" aria-label={`Remove ${t}`}>
                  <X className="size-3.5" aria-hidden />
                </button>
              </motion.li>
            ))}
          </AnimatePresence>
        </motion.ul>
      </LayoutGroup>
      {items.length < 10 && (
        <div className="mt-3 flex flex-wrap items-center gap-1.5 text-xs text-slate-500">
          <span>Ideas:</span>
          {ideas
            .filter((i) => !items.includes(i))
            .map((i) => (
              <button key={i} type="button" onClick={() => add(i)} className="rounded-full border border-dashed border-slate-300 px-2.5 py-0.5 hover:border-violet-400 hover:text-violet-700">
                + {i}
              </button>
            ))}
        </div>
      )}
    </div>
  );
}
