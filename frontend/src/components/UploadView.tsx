import {
  ArrowRight,
  Bookmark,
  Briefcase,
  ClipboardPaste,
  CloudUpload,
  FileUp,
  LibraryBig,
  LoaderCircle,
  Pencil,
  Plus,
  ShieldCheck,
  SlidersHorizontal,
  Trash2,
  Users,
  X,
} from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useRef, useState } from "react";
import { EASE, cn, formatBytes, seniority } from "../lib/format";
import type { JobRole, RuleSet } from "../types";
import { ACCEPT, DropZone, ExtBadge, MAX_FILES, MAX_MB, SelectedFile, useDrop, validateFiles } from "./files";
import RolePicker from "./RolePicker";
import { useToast } from "./Toast";

export type JdInput =
  | { kind: "role"; roleId: string }
  | { kind: "paste"; text: string; saveAs: string | null }
  | { kind: "file"; file: File; saveAs: string | null };

type Mode = JdInput["kind"];

interface Props {
  roles: JobRole[];
  rolesLoading: boolean;
  selectedRoleId: string | null;
  onSelectRole: (id: string) => void;
  onCreateRole: () => void;
  onEditRole: (role: JobRole) => void;
  onManageRoles: () => void;
  /** Saved AI rule sets HR can screen with (null selection = the default AI rules) */
  ruleSets: RuleSet[];
  selectedRuleSetId: string | null;
  onSelectRuleSet: (id: string | null) => void;
  onManageRules: () => void;
  /** Progress label while submitting, e.g. "Uploading 12 of 40…" */
  busy: string | null;
  onSubmit: (jd: JdInput, resumes: File[]) => void;
}

const fadeUp = {
  hidden: { opacity: 0, y: 18 },
  show: (i: number) => ({ opacity: 1, y: 0, transition: { duration: 0.6, ease: EASE, delay: 0.08 * i } }),
};

const MODES: [Mode, string, typeof Briefcase][] = [
  ["role", "Saved role", LibraryBig],
  ["paste", "Paste", ClipboardPaste],
  ["file", "Upload", FileUp],
];

export default function UploadView(props: Props) {
  const { roles, rolesLoading, selectedRoleId, onSelectRole, onCreateRole, onEditRole, onManageRoles, busy, onSubmit } = props;
  const { ruleSets, selectedRuleSetId, onSelectRuleSet, onManageRules } = props;
  const notify = useToast();
  const [mode, setMode] = useState<Mode>(selectedRoleId ? "role" : "paste");
  const [jdText, setJdText] = useState("");
  const [jdFile, setJdFile] = useState<File | null>(null);
  const [saveRole, setSaveRole] = useState(false);
  const [saveTitle, setSaveTitle] = useState("");
  const [resumes, setResumes] = useState<File[]>([]);
  const resumeInput = useRef<HTMLInputElement>(null);
  const jdInput = useRef<HTMLInputElement>(null);
  const modeTouched = useRef(false);

  // Default to the saved-role dropdown once roles exist (unless the user already picked a mode).
  useEffect(() => {
    if (!rolesLoading && roles.length > 0 && !modeTouched.current) setMode("role");
  }, [rolesLoading, roles.length]);
  useEffect(() => {
    if (selectedRoleId) setMode("role");
  }, [selectedRoleId]);

  const selectedRole = roles.find((r) => r.id === selectedRoleId) ?? null;

  const reportProblems = (problems: string[]) => {
    if (!problems.length) return;
    notify({
      kind: "error",
      title: problems.length === 1 ? "1 file skipped" : `${problems.length} files skipped`,
      body: problems.slice(0, 3).join(" ") + (problems.length > 3 ? " …" : ""),
    });
  };

  const addResumes = (files: File[]) => {
    const seen = new Set(resumes.map((f) => `${f.name}:${f.size}`));
    const fresh = files.filter((f) => !seen.has(`${f.name}:${f.size}`));
    const { ok, problems } = validateFiles(fresh, resumes.length);
    if (ok.length) setResumes((prev) => [...prev, ...ok]);
    reportProblems(problems);
  };

  const pickJd = (files: File[]) => {
    const { ok, problems } = validateFiles(files.slice(0, 1), 0, 1);
    if (ok[0]) {
      setJdFile(ok[0]);
      setMode("file");
    }
    reportProblems(problems);
  };

  const resumeDrop = useDrop(addResumes);
  const jdDrop = useDrop(pickJd);

  const saveOk = !saveRole || saveTitle.trim().length >= 2;
  const jdReady =
    mode === "role" ? selectedRole !== null : mode === "paste" ? jdText.trim().length >= 30 && saveOk : jdFile !== null && saveOk;
  const canSubmit = jdReady && resumes.length > 0 && !busy;
  const totalSize = resumes.reduce((s, f) => s + f.size, 0);

  const submit = () => {
    if (!canSubmit) return;
    const saveAs = saveRole ? saveTitle.trim() : null;
    const jd: JdInput =
      mode === "role"
        ? { kind: "role", roleId: selectedRole!.id }
        : mode === "paste"
          ? { kind: "paste", text: jdText, saveAs }
          : { kind: "file", file: jdFile!, saveAs };
    onSubmit(jd, resumes);
  };

  const switchMode = (m: Mode) => {
    modeTouched.current = true;
    setMode(m);
  };

  return (
    <div className="mx-auto max-w-6xl px-4 pb-24 pt-6 sm:px-6 sm:pt-12">
      {/* Hero */}
      <motion.div initial="hidden" animate="show" className="mx-auto max-w-3xl text-center">
        <motion.h1
          variants={fadeUp}
          custom={1}
          className="font-display text-4xl font-semibold leading-[1.05] tracking-tight text-balance sm:text-6xl"
        >
          Find your best candidates{" "}
          <span className="relative whitespace-nowrap">
            <span className="bg-gradient-to-r from-violet-600 via-indigo-600 to-sky-500 bg-clip-text text-transparent">
              in minutes
            </span>
            <svg viewBox="0 0 300 12" className="absolute -bottom-2 left-0 w-full" aria-hidden>
              <motion.path
                d="M2 9 C 80 2, 220 2, 298 8"
                fill="none"
                stroke="url(#u)"
                strokeWidth="4"
                strokeLinecap="round"
                initial={{ pathLength: 0 }}
                animate={{ pathLength: 1 }}
                transition={{ duration: 1, delay: 0.7, ease: EASE }}
              />
              <defs>
                <linearGradient id="u" x1="0" x2="1">
                  <stop offset="0" stopColor="#7c3aed" />
                  <stop offset="1" stopColor="#0ea5e9" />
                </linearGradient>
              </defs>
            </svg>
          </span>
          , not days.
        </motion.h1>
        <motion.p
          variants={fadeUp}
          custom={2}
          className="mx-auto mt-5 max-w-xl text-pretty text-base leading-relaxed text-slate-600 sm:text-lg"
        >
          Upload a job description and a stack of resumes. Specialised AI agents read, score and rank every candidate with
          clear reasoning.
        </motion.p>
      </motion.div>

      <div className="mt-10 grid gap-5 lg:grid-cols-2">
        {/* JD panel */}
        <motion.section
          variants={fadeUp}
          custom={3}
          initial="hidden"
          animate="show"
          aria-labelledby="jd-heading"
          className="glass relative z-10 flex flex-col rounded-3xl p-5 sm:p-6"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <StepBadge n={1} done={jdReady} />
              <div>
                <h2 id="jd-heading" className="whitespace-nowrap font-display text-lg font-semibold">
                  Job role
                </h2>
                <p className="text-xs text-slate-500">What are you hiring for?</p>
              </div>
            </div>
            <div role="tablist" aria-label="Job description source" className="flex rounded-full bg-slate-100 p-1 text-xs font-medium">
              {MODES.map(([key, label, Icon]) => (
                <button
                  key={key}
                  type="button"
                  role="tab"
                  aria-selected={mode === key}
                  onClick={() => switchMode(key)}
                  className={cn(
                    "relative z-10 flex items-center gap-1.5 rounded-full px-2.5 py-1.5 transition-colors sm:px-3",
                    mode === key ? "text-ink" : "text-slate-500 hover:text-slate-700",
                  )}
                >
                  {mode === key && (
                    <motion.span
                      layoutId="jd-tab"
                      className="absolute inset-0 -z-10 rounded-full bg-white shadow-sm"
                      transition={{ type: "spring", stiffness: 500, damping: 35 }}
                    />
                  )}
                  <Icon className="size-3.5" aria-hidden /> {label}
                </button>
              ))}
            </div>
          </div>

          <div className="mt-5 flex flex-1 flex-col">
            <AnimatePresence mode="wait" initial={false}>
              <motion.div
                key={mode}
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -8 }}
                transition={{ duration: 0.22, ease: EASE }}
                className="flex flex-1 flex-col"
              >
                {mode === "role" &&
                  (!rolesLoading && roles.length === 0 ? (
                    <div className="flex min-h-64 flex-1 flex-col items-center justify-center rounded-2xl border-2 border-dashed border-slate-200 bg-white/50 p-6 text-center">
                      <span className="grid size-14 place-items-center rounded-2xl bg-violet-50 text-violet-600">
                        <LibraryBig className="size-7" aria-hidden />
                      </span>
                      <p className="mt-4 font-semibold">No saved job roles yet</p>
                      <p className="mt-1 max-w-xs text-sm text-slate-500">
                        Save a role once and pick it from this list every time new resumes arrive.
                      </p>
                      <button type="button" className="btn-primary mt-5 !py-2" onClick={onCreateRole}>
                        <Plus className="size-4" aria-hidden /> Create a job role
                      </button>
                    </div>
                  ) : (
                    <div className="flex min-h-64 flex-1 flex-col gap-4">
                      <RolePicker
                        roles={roles}
                        loading={rolesLoading}
                        value={selectedRoleId}
                        onChange={onSelectRole}
                        onCreate={onCreateRole}
                        onManage={onManageRoles}
                      />
                      <AnimatePresence mode="wait">
                        {selectedRole ? (
                          <RolePreview key={selectedRole.id} role={selectedRole} onEdit={() => onEditRole(selectedRole)} />
                        ) : (
                          <motion.p
                            key="hint"
                            initial={{ opacity: 0 }}
                            animate={{ opacity: 1 }}
                            exit={{ opacity: 0 }}
                            className="flex flex-1 items-center justify-center rounded-2xl bg-white/40 p-6 text-center text-sm text-slate-500"
                          >
                            Select a role to see what candidates will be scored against.
                          </motion.p>
                        )}
                      </AnimatePresence>
                    </div>
                  ))}

                {mode === "paste" && (
                  <div className="relative flex-1">
                    <label htmlFor="jd-text" className="sr-only">
                      Job description text
                    </label>
                    <textarea
                      id="jd-text"
                      value={jdText}
                      onChange={(e) => setJdText(e.target.value)}
                      maxLength={60000}
                      placeholder={"e.g. Senior Backend Engineer\n\nWe're looking for 5+ years of Python, FastAPI and AWS…"}
                      className="scrollbar-thin h-full min-h-56 w-full resize-none rounded-2xl border border-slate-200 bg-white/80 p-4 text-sm leading-relaxed transition placeholder:text-slate-400 focus:border-violet-400 focus:outline-none focus:ring-4 focus:ring-violet-500/10"
                    />
                    <span
                      className={cn(
                        "pointer-events-none absolute bottom-3 right-4 text-[11px] tabular-nums",
                        jdText.trim().length > 0 && jdText.trim().length < 30 ? "text-amber-600" : "text-slate-400",
                      )}
                    >
                      {jdText.trim().length > 0 && jdText.trim().length < 30
                        ? "Add a bit more detail"
                        : `${jdText.length.toLocaleString()} chars`}
                    </span>
                  </div>
                )}

                {mode === "file" &&
                  (jdFile ? (
                    <SelectedFile
                      file={jdFile}
                      className="min-h-56 flex-1"
                      onReplace={() => jdInput.current?.click()}
                      onRemove={() => setJdFile(null)}
                    />
                  ) : (
                    <DropZone
                      className="!min-h-56 flex-1"
                      over={jdDrop.over}
                      dropProps={jdDrop.props}
                      onBrowse={() => jdInput.current?.click()}
                      icon={<Briefcase className="size-6" aria-hidden />}
                      title="Drop the job description here"
                      hint="PDF, DOCX or TXT"
                    />
                  ))}

                {mode !== "role" && (
                  <SaveAsRole
                    checked={saveRole}
                    onChecked={setSaveRole}
                    title={saveTitle}
                    onTitle={setSaveTitle}
                  />
                )}
              </motion.div>
            </AnimatePresence>
            <input
              ref={jdInput}
              type="file"
              accept={ACCEPT}
              className="sr-only"
              tabIndex={-1}
              aria-label="Upload job description file"
              onChange={(e) => {
                pickJd(Array.from(e.target.files ?? []));
                e.target.value = "";
              }}
            />
          </div>

          <RuleSetPicker
            ruleSets={ruleSets}
            value={selectedRuleSetId}
            onChange={onSelectRuleSet}
            onManage={onManageRules}
            disabled={!!busy}
          />
        </motion.section>

        {/* Resumes panel */}
        <motion.section
          variants={fadeUp}
          custom={4}
          initial="hidden"
          animate="show"
          aria-labelledby="cv-heading"
          className="glass flex flex-col rounded-3xl p-5 sm:p-6"
        >
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <StepBadge n={2} done={resumes.length > 0} />
              <div>
                <h2 id="cv-heading" className="font-display text-lg font-semibold">
                  Resumes
                </h2>
                <p className="text-xs text-slate-500">
                  Up to {MAX_FILES} files · {MAX_MB} MB each
                </p>
              </div>
            </div>
            <AnimatePresence>
              {resumes.length > 0 && !busy && (
                <motion.button
                  type="button"
                  initial={{ opacity: 0, x: 8 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0, x: 8 }}
                  onClick={() => setResumes([])}
                  className="flex items-center gap-1.5 rounded-full px-2.5 py-1.5 text-xs font-medium text-slate-500 transition hover:bg-rose-50 hover:text-rose-600"
                >
                  <Trash2 className="size-3.5" aria-hidden /> Clear all
                </motion.button>
              )}
            </AnimatePresence>
          </div>

          <div className="mt-5">
            <DropZone
              compact={resumes.length > 0}
              over={resumeDrop.over}
              dropProps={resumeDrop.props}
              onBrowse={() => resumeInput.current?.click()}
              icon={<CloudUpload className="size-6" aria-hidden />}
              title={resumes.length ? "Add more resumes" : "Drop resumes here"}
              hint="PDF, DOCX or TXT · select many at once"
            />
            <input
              ref={resumeInput}
              type="file"
              multiple
              accept={ACCEPT}
              className="sr-only"
              tabIndex={-1}
              aria-label="Upload resumes"
              onChange={(e) => {
                addResumes(Array.from(e.target.files ?? []));
                e.target.value = "";
              }}
            />
          </div>

          <AnimatePresence initial={false}>
            {resumes.length > 0 && (
              <motion.div
                initial={{ opacity: 0, height: 0 }}
                animate={{ opacity: 1, height: "auto" }}
                exit={{ opacity: 0, height: 0 }}
                transition={{ duration: 0.3, ease: EASE }}
                className="overflow-hidden"
              >
                <div className="mt-4 flex items-center justify-between text-xs text-slate-500">
                  <span className="flex items-center gap-1.5 font-medium text-slate-700">
                    <Users className="size-3.5" aria-hidden />
                    {resumes.length} {resumes.length === 1 ? "resume" : "resumes"}
                  </span>
                  <span className="tabular-nums">{formatBytes(totalSize)}</span>
                </div>
                <ul className="scrollbar-thin mt-2 max-h-60 space-y-1.5 overflow-y-auto pr-1" aria-label="Selected resumes">
                  <AnimatePresence initial={false}>
                    {resumes.map((f) => (
                      <motion.li
                        key={`${f.name}:${f.size}`}
                        layout
                        initial={{ opacity: 0, x: -12 }}
                        animate={{ opacity: 1, x: 0 }}
                        exit={{ opacity: 0, x: 24, transition: { duration: 0.15 } }}
                        transition={{ duration: 0.25, ease: EASE }}
                        className="group flex items-center gap-3 rounded-xl border border-slate-100 bg-white/80 p-2 pr-2.5"
                      >
                        <ExtBadge name={f.name} />
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-sm font-medium">{f.name}</p>
                          <p className="text-[11px] text-slate-400">{formatBytes(f.size)}</p>
                        </div>
                        <button
                          type="button"
                          disabled={!!busy}
                          onClick={() => setResumes((r) => r.filter((x) => x !== f))}
                          aria-label={`Remove ${f.name}`}
                          className="rounded-full p-1.5 text-slate-300 transition hover:bg-rose-50 hover:text-rose-600 group-hover:text-slate-500"
                        >
                          <X className="size-4" />
                        </button>
                      </motion.li>
                    ))}
                  </AnimatePresence>
                </ul>
              </motion.div>
            )}
          </AnimatePresence>
        </motion.section>
      </div>

      {/* CTA */}
      <motion.div variants={fadeUp} custom={5} initial="hidden" animate="show" className="mt-8 flex flex-col items-center gap-3">
        <motion.button
          type="button"
          onClick={submit}
          disabled={!canSubmit}
          whileHover={canSubmit ? { scale: 1.03 } : undefined}
          whileTap={canSubmit ? { scale: 0.98 } : undefined}
          className="btn-primary group min-w-64 !px-8 !py-3.5 text-base"
        >
          {canSubmit && <span aria-hidden className="shimmer absolute inset-0" />}
          {busy ? (
            <>
              <LoaderCircle className="size-5 animate-spin" aria-hidden /> {busy}
            </>
          ) : (
            <>
              Screen {resumes.length > 0 ? `${resumes.length} ` : ""}
              {resumes.length === 1 ? "candidate" : "candidates"}
              <ArrowRight className="size-5 transition-transform group-hover:translate-x-1" aria-hidden />
            </>
          )}
        </motion.button>
        <p className="flex items-center gap-1.5 text-center text-xs text-slate-500" aria-live="polite">
          {!jdReady ? (
            mode === "role" ? (
              "Choose a job role to continue"
            ) : !saveOk ? (
              "Give the new role a title to save it"
            ) : (
              "Add a job description to continue"
            )
          ) : !resumes.length ? (
            "Add at least one resume to continue"
          ) : (
            <>
              <ShieldCheck className="size-3.5 text-emerald-600" aria-hidden />
              Scored on skills and experience only. Names and personal traits aren't used.
            </>
          )}
        </p>
      </motion.div>
    </div>
  );
}

/** Choose which saved AI rules this screening uses. "Default AI rules" is the settings from the AI rules page. */
function RuleSetPicker({ ruleSets, value, onChange, onManage, disabled }: {
  ruleSets: RuleSet[];
  value: string | null;
  onChange: (id: string | null) => void;
  onManage: () => void;
  disabled: boolean;
}) {
  const selected = ruleSets.find((r) => r.id === value) ?? null;
  return (
    <div className="mt-5 rounded-2xl border border-slate-200/70 bg-white/60 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <label htmlFor="rule-set" className="flex items-center gap-1.5 text-sm font-medium">
          <SlidersHorizontal className="size-4 text-violet-600" aria-hidden /> AI rules
        </label>
        <button
          type="button"
          onClick={onManage}
          className="rounded-full px-2 py-1 text-xs font-medium text-slate-500 transition hover:bg-violet-50 hover:text-violet-700"
        >
          Manage rules
        </button>
      </div>
      <select
        id="rule-set"
        value={value ?? ""}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value || null)}
        className="mt-2 w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-700 transition focus:border-violet-400 focus:outline-none focus:ring-4 focus:ring-violet-500/10 disabled:opacity-60"
      >
        <option value="">Default AI rules</option>
        {ruleSets.map((r) => (
          <option key={r.id} value={r.id}>
            {r.name}
          </option>
        ))}
      </select>
      <p className="mt-2 text-xs text-slate-500" aria-live="polite">
        {selected
          ? selected.summary.slice(0, 2).join(" ")
          : ruleSets.length === 0
            ? "Save your own rule sets on the AI rules page to pick them here."
            : "The rules saved as default on the AI rules page."}
      </p>
    </div>
  );
}

function RolePreview({ role, onEdit }: { role: JobRole; onEdit: () => void }) {
  const p = role.profile;
  return (
    <motion.div
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -6 }}
      transition={{ duration: 0.3, ease: EASE }}
      className="flex-1 rounded-2xl border border-slate-200/70 bg-white/70 p-4"
    >
      <div className="flex items-start justify-between gap-3">
        <p className="text-xs font-semibold uppercase tracking-widest text-slate-500">
          {[seniority(p.seniority), p.min_years_experience ? `${p.min_years_experience}+ yrs` : null]
            .filter(Boolean)
            .join(" · ") || role.title}
        </p>
        <button
          type="button"
          onClick={onEdit}
          className="-mr-1 -mt-1 flex items-center gap-1 rounded-full px-2 py-1 text-xs font-medium text-slate-500 transition hover:bg-violet-50 hover:text-violet-700"
        >
          <Pencil className="size-3" aria-hidden /> Edit
        </button>
      </div>
      <p className="mt-1.5 line-clamp-3 text-sm leading-relaxed text-slate-700">{p.summary}</p>
      <p className="mt-3 text-xs font-medium text-slate-500">Required</p>
      <div className="mt-1 flex flex-wrap gap-1.5">
        {p.required_skills.map((s, i) => (
          <motion.span
            key={s}
            initial={{ opacity: 0, scale: 0.85 }}
            animate={{ opacity: 1, scale: 1 }}
            transition={{ delay: 0.05 + i * 0.025 }}
            className="chip bg-violet-50 text-violet-700 ring-violet-600/15"
          >
            {s}
          </motion.span>
        ))}
      </div>
      {p.nice_to_have_skills.length > 0 && (
        <>
          <p className="mt-3 text-xs font-medium text-slate-500">Nice to have</p>
          <div className="mt-1 flex flex-wrap gap-1.5">
            {p.nice_to_have_skills.slice(0, 8).map((s) => (
              <span key={s} className="chip border border-dashed border-slate-300 bg-transparent text-slate-500 ring-0">
                {s}
              </span>
            ))}
          </div>
        </>
      )}
    </motion.div>
  );
}

function SaveAsRole({ checked, onChecked, title, onTitle }: {
  checked: boolean;
  onChecked: (v: boolean) => void;
  title: string;
  onTitle: (v: string) => void;
}) {
  return (
    <div className="mt-3 rounded-2xl border border-slate-200/70 bg-white/60 p-3">
      <label className="flex cursor-pointer items-center gap-3 text-sm">
        <span className="relative inline-flex">
          <input
            type="checkbox"
            checked={checked}
            onChange={(e) => onChecked(e.target.checked)}
            className="peer sr-only"
          />
          <span className="h-5 w-9 rounded-full bg-slate-200 transition-colors peer-checked:bg-violet-600 peer-focus-visible:ring-2 peer-focus-visible:ring-violet-400 peer-focus-visible:ring-offset-2" />
          <span className="absolute left-0.5 top-0.5 size-4 rounded-full bg-white shadow transition-transform peer-checked:translate-x-4" />
        </span>
        <span className="flex items-center gap-1.5 font-medium">
          <Bookmark className="size-4 text-violet-600" aria-hidden /> Save as a job role for next time
        </span>
      </label>
      <AnimatePresence initial={false}>
        {checked && (
          <motion.div
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: "auto" }}
            exit={{ opacity: 0, height: 0 }}
            transition={{ duration: 0.25, ease: EASE }}
            className="overflow-hidden"
          >
            <label htmlFor="save-role-title" className="sr-only">
              Role title
            </label>
            <input
              id="save-role-title"
              value={title}
              onChange={(e) => onTitle(e.target.value)}
              maxLength={120}
              placeholder="Role title, e.g. Senior Backend Engineer"
              className="mt-3 w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm placeholder:text-slate-400 focus:border-violet-400 focus:outline-none focus:ring-4 focus:ring-violet-500/10"
            />
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

function StepBadge({ n, done }: { n: number; done: boolean }) {
  return (
    <span
      className={cn(
        "relative grid size-9 place-items-center rounded-xl font-display text-sm font-semibold transition-colors duration-300",
        done ? "bg-emerald-500 text-white shadow-md shadow-emerald-500/30" : "bg-slate-900/5 text-slate-500",
      )}
    >
      <AnimatePresence mode="wait" initial={false}>
        <motion.span
          key={done ? "done" : "n"}
          initial={{ scale: 0.4, opacity: 0 }}
          animate={{ scale: 1, opacity: 1 }}
          exit={{ scale: 0.4, opacity: 0 }}
          transition={{ type: "spring", stiffness: 500, damping: 25 }}
        >
          {done ? (
            <svg viewBox="0 0 24 24" className="size-4.5" fill="none" stroke="currentColor" strokeWidth="3" aria-label="Done">
              <motion.path
                d="M5 12.5l4.5 4.5L19 7.5"
                strokeLinecap="round"
                strokeLinejoin="round"
                initial={{ pathLength: 0 }}
                animate={{ pathLength: 1 }}
                transition={{ duration: 0.35, delay: 0.05 }}
              />
            </svg>
          ) : (
            n
          )}
        </motion.span>
      </AnimatePresence>
    </span>
  );
}
