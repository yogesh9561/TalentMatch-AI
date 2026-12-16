import { BookmarkPlus, Check, FolderHeart, LoaderCircle, Pencil, Trash2, Undo2 } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useState, type FormEvent } from "react";
import { EASE, cn, timeAgo } from "../../lib/format";
import type { RuleSet } from "../../types";

interface Props {
  ruleSets: RuleSet[];
  /** The rule set currently open in the editor below (null = editing the default AI rules) */
  editingId: string | null;
  busy: boolean;
  onEdit: (rs: RuleSet) => void;
  onStopEditing: () => void;
  /** Saves the current settings as a new rule set. Resolves true when it worked (the name box then clears). */
  onSaveNew: (name: string) => Promise<boolean>;
  onDelete: (rs: RuleSet) => Promise<void>;
}

/** Named, saved AI rules. HR picks one in the dropdown on the screening form. */
export default function RuleSetsPanel({ ruleSets, editingId, busy, onEdit, onStopEditing, onSaveNew, onDelete }: Props) {
  const [name, setName] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const editing = ruleSets.find((r) => r.id === editingId) ?? null;
  const nameOk = name.trim().length >= 2;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!nameOk || busy) return;
    if (await onSaveNew(name.trim())) setName("");
  };

  return (
    <section id="rule-sets" aria-labelledby="rule-sets-heading" className="glass mt-4 rounded-3xl p-5 sm:p-6">
      <div className="flex items-start gap-3">
        <span className="grid size-10 shrink-0 place-items-center rounded-2xl bg-gradient-to-br from-violet-500 to-indigo-500 text-white shadow-md shadow-violet-500/30">
          <FolderHeart className="size-5" aria-hidden />
        </span>
        <div className="min-w-0">
          <h2 id="rule-sets-heading" className="font-display text-lg font-semibold">
            My rule sets
          </h2>
          <p className="text-sm text-slate-600">
            Save your settings under a name, like "Senior hire" or "Campus drive". Then pick it from the list when you start a
            screening.
          </p>
        </div>
      </div>

      {ruleSets.length === 0 ? (
        <p className="mt-4 rounded-2xl bg-slate-50 p-4 text-sm text-slate-500">
          Nothing saved yet. Set the rules below the way you like, then name and save them here.
        </p>
      ) : (
        <ul className="mt-4 flex gap-3 overflow-x-auto pb-2 [scrollbar-width:thin]" aria-label="Saved rule sets">
          {ruleSets.map((rs) => {
            const on = rs.id === editingId;
            return (
              <li key={rs.id} className="shrink-0">
                <button
                  type="button"
                  onClick={() => onEdit(rs)}
                  aria-pressed={on}
                  className={cn(
                    "relative w-52 rounded-2xl border p-3 text-left transition-colors",
                    on ? "border-transparent bg-white shadow-lg shadow-violet-500/15 ring-2 ring-violet-500" : "border-slate-200 bg-white/70 hover:border-violet-300",
                  )}
                >
                  <p className="flex items-center gap-1.5 pr-5 text-sm font-semibold">
                    <span className="truncate">{rs.name}</span>
                  </p>
                  <p className="mt-0.5 line-clamp-2 min-h-8 text-xs text-slate-500">{rs.summary[0]}</p>
                  <p className="mt-1.5 text-[11px] text-slate-400">Updated {timeAgo(rs.updated_at)}</p>
                  {on && (
                    <span className="absolute right-2 top-2 grid size-5 place-items-center rounded-full bg-violet-600 text-white">
                      <Check className="size-3" aria-hidden />
                    </span>
                  )}
                </button>
              </li>
            );
          })}
        </ul>
      )}

      <AnimatePresence initial={false}>
        {editing && (
          <motion.div
            key="editing"
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: "auto" }}
            exit={{ opacity: 0, height: 0 }}
            transition={{ duration: 0.25, ease: EASE }}
            className="overflow-hidden"
          >
            <div className="mt-3 flex flex-wrap items-center gap-2 rounded-2xl bg-violet-50 px-4 py-3 text-sm text-violet-900">
              <Pencil className="size-4 shrink-0" aria-hidden />
              <p className="min-w-0 flex-1">
                Editing <b className="break-words">{editing.name}</b>. Changes below save to this rule set, not to the default
                rules.
              </p>
              {confirmDelete ? (
                <span className="flex items-center gap-2">
                  <span className="text-rose-700">Delete it?</span>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={async () => {
                      await onDelete(editing);
                      setConfirmDelete(false);
                    }}
                    className="rounded-full bg-rose-600 px-3 py-1 text-xs font-semibold text-white disabled:opacity-60"
                  >
                    Yes, delete
                  </button>
                  <button type="button" onClick={() => setConfirmDelete(false)} className="btn-ghost !px-3 !py-1 text-xs">
                    Keep
                  </button>
                </span>
              ) : (
                <span className="flex items-center gap-1">
                  <button type="button" onClick={onStopEditing} className="btn-ghost !px-3 !py-1 text-xs">
                    <Undo2 className="size-3.5" aria-hidden /> Back to default rules
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmDelete(true)}
                    className="rounded-full p-1.5 text-slate-500 transition hover:bg-rose-50 hover:text-rose-600"
                    aria-label={`Delete rule set ${editing.name}`}
                  >
                    <Trash2 className="size-4" aria-hidden />
                  </button>
                </span>
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      <form onSubmit={submit} className="mt-4 flex flex-wrap items-center gap-2">
        <label htmlFor="rule-set-name" className="sr-only">
          Name for the new rule set
        </label>
        <input
          id="rule-set-name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          maxLength={60}
          placeholder="Name these settings, e.g. Senior hire"
          className="min-w-0 flex-1 rounded-full border border-slate-200 bg-white/80 px-4 py-2 text-sm placeholder:text-slate-400 focus:border-violet-400 focus:outline-none focus:ring-4 focus:ring-violet-500/10"
        />
        <button type="submit" disabled={!nameOk || busy} className="btn-primary !py-2">
          {busy ? <LoaderCircle className="size-4 animate-spin" aria-hidden /> : <BookmarkPlus className="size-4" aria-hidden />}
          Save as new rule set
        </button>
      </form>
    </section>
  );
}
