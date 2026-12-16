import { Check, GitCompareArrows, X } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useCallback, useState } from "react";
import { cn } from "../lib/format";

export const MIN_COMPARE = 2;
export const MAX_COMPARE = 5;

/** Ordered set of selected keys, capped at MAX_COMPARE (picks beyond the cap are ignored). */
export function useCompareSelection() {
  const [keys, setKeys] = useState<string[]>([]);
  const toggle = useCallback((key: string) => {
    setKeys((cur) => (cur.includes(key) ? cur.filter((k) => k !== key) : cur.length >= MAX_COMPARE ? cur : [...cur, key]));
  }, []);
  const clear = useCallback(() => setKeys([]), []);
  const prune = useCallback((valid: Set<string>) => setKeys((cur) => (cur.every((k) => valid.has(k)) ? cur : cur.filter((k) => valid.has(k)))), []);
  return { keys, toggle, clear, prune };
}

export function CompareCheckbox({
  checked,
  disabled,
  label,
  onChange,
}: {
  checked: boolean;
  disabled?: boolean;
  label: string;
  onChange: () => void;
}) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={checked}
      aria-label={label}
      title={disabled ? `You can compare up to ${MAX_COMPARE} candidates` : "Select to compare"}
      disabled={disabled}
      onClick={onChange}
      className={cn(
        "grid size-6 shrink-0 place-items-center rounded-md border transition focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-violet-500/20",
        checked ? "border-violet-600 bg-violet-600 text-white" : "border-slate-300 bg-white/80 text-transparent hover:border-violet-400",
        disabled && !checked && "cursor-not-allowed opacity-40 hover:border-slate-300",
      )}
    >
      <Check className="size-4" aria-hidden />
    </button>
  );
}

/** Floating action bar shown while candidates are selected. */
export default function CompareBar({ count, onCompare, onClear }: { count: number; onCompare: () => void; onClear: () => void }) {
  const ready = count >= MIN_COMPARE;
  return (
    <AnimatePresence>
      {count > 0 && (
        <motion.div
          initial={{ opacity: 0, y: 24 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: 24 }}
          className="fixed inset-x-0 bottom-6 z-40 mx-auto flex w-fit max-w-[calc(100vw-2rem)] items-center gap-3 rounded-full border border-slate-200 bg-white/95 py-2 pl-5 pr-2 shadow-xl backdrop-blur"
        >
          <p className="text-sm text-slate-700" aria-live="polite">
            <span className="font-semibold tabular-nums">{count}</span> selected
            <span className="hidden text-slate-400 sm:inline">
              {ready ? ` · up to ${MAX_COMPARE}` : ` · pick ${MIN_COMPARE - count} more`}
            </span>
          </p>
          <button type="button" onClick={onClear} aria-label="Clear selection" className="rounded-full p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700">
            <X className="size-4" />
          </button>
          <button type="button" onClick={onCompare} disabled={!ready} className="btn-primary !py-2 disabled:opacity-50">
            <GitCompareArrows className="size-4" aria-hidden /> Compare
          </button>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
