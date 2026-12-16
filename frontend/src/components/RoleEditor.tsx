import { Briefcase, ClipboardPaste, FileUp, LoaderCircle, ScanText, Sparkles } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useRef, useState } from "react";
import { createRole, updateRole, uploadFiles } from "../api";
import { EASE, cn } from "../lib/format";
import type { JobRole } from "../types";
import { ACCEPT, DropZone, SelectedFile, useDrop, validateFiles } from "./files";
import Modal from "./Modal";
import { useToast } from "./Toast";

interface Props {
  open: boolean;
  /** Role to edit; null/undefined creates a new one */
  role?: JobRole | null;
  /** Prefill when saving a pasted JD from the screening form */
  initial?: { title?: string; jdText?: string };
  onClose: () => void;
  onSaved: (role: JobRole) => void;
}

const inputCls =
  "w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-sm transition placeholder:text-slate-400 focus:border-violet-400 focus:outline-none focus:ring-4 focus:ring-violet-500/10";

export default function RoleEditor({ open, role, initial, onClose, onSaved }: Props) {
  const notify = useToast();
  const [title, setTitle] = useState("");
  const [department, setDepartment] = useState("");
  const [mode, setMode] = useState<"paste" | "file">("paste");
  const [jdText, setJdText] = useState("");
  const [jdFile, setJdFile] = useState<File | null>(null);
  const [saving, setSaving] = useState<null | "upload" | "analyze">(null);
  const [error, setError] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setTitle(role?.title ?? initial?.title ?? "");
    setDepartment(role?.department ?? "");
    setJdText(role?.jd_text ?? initial?.jdText ?? "");
    setJdFile(null);
    setMode("paste");
    setError(null);
    setSaving(null);
    // Only reinitialize when the editor opens or switches role; `initial` is read at that moment.
  }, [open, role?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const pickFile = (files: File[]) => {
    const { ok, problems } = validateFiles(files.slice(0, 1), 0, 1);
    if (ok[0]) setJdFile(ok[0]);
    if (problems.length) notify({ kind: "error", title: "File skipped", body: problems[0] });
  };
  const drop = useDrop(pickFile);

  const jdOk = mode === "paste" ? jdText.trim().length >= 30 : jdFile !== null;
  const canSave = title.trim().length >= 2 && jdOk && !saving;

  const save = async () => {
    if (!canSave) return;
    setError(null);
    try {
      let jd_key: string | undefined;
      if (mode === "file" && jdFile) {
        setSaving("upload");
        jd_key = (await uploadFiles([jdFile]))[0].key;
      }
      setSaving("analyze");
      const input = {
        title: title.trim(),
        department: department.trim(),
        ...(jd_key ? { jd_key } : { jd_text: jdText }),
      };
      const saved = role ? await updateRole(role.id, input) : await createRole(input);
      notify({ kind: "success", title: role ? "Role updated" : "Role saved", body: `${saved.title} is ready for screening.` });
      onSaved(saved);
    } catch (e) {
      setError((e as Error).message);
      setSaving(null);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      locked={saving !== null}
      title={role ? "Edit job role" : "New job role"}
      description="Save a job description once and reuse it for every screening."
      footer={
        <>
          <button type="button" className="btn-ghost" onClick={onClose} disabled={saving !== null}>
            Cancel
          </button>
          <button type="button" className="btn-primary" onClick={save} disabled={!canSave}>
            {saving ? (
              <>
                <LoaderCircle className="size-4 animate-spin" aria-hidden />
                {saving === "upload" ? "Uploading…" : "Analyzing…"}
              </>
            ) : (
              <>
                <Sparkles className="size-4" aria-hidden /> {role ? "Save changes" : "Save role"}
              </>
            )}
          </button>
        </>
      }
    >
      <div className="relative">
        <form
          className="space-y-5"
          onSubmit={(e) => {
            e.preventDefault();
            save();
          }}
          aria-busy={saving !== null}
        >
          <div className="grid gap-4 sm:grid-cols-[1fr_14rem]">
            <div>
              <label htmlFor="role-title" className="mb-1.5 block text-sm font-medium">
                Role title <span className="text-rose-500">*</span>
              </label>
              <input
                id="role-title"
                data-autofocus
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                maxLength={120}
                placeholder="e.g. Senior Backend Engineer"
                className={inputCls}
                required
              />
            </div>
            <div>
              <label htmlFor="role-dept" className="mb-1.5 block text-sm font-medium">
                Department
              </label>
              <input
                id="role-dept"
                value={department}
                onChange={(e) => setDepartment(e.target.value)}
                maxLength={80}
                placeholder="e.g. Engineering"
                className={inputCls}
              />
            </div>
          </div>

          <div>
            <div className="mb-1.5 flex items-center justify-between">
              <span className="text-sm font-medium" id="role-jd-label">
                Job description <span className="text-rose-500">*</span>
              </span>
              <div role="tablist" aria-label="Job description input" className="flex rounded-full bg-slate-100 p-1 text-xs font-medium">
                {(
                  [
                    ["paste", "Paste", ClipboardPaste],
                    ["file", "Upload", FileUp],
                  ] as const
                ).map(([key, label, Icon]) => (
                  <button
                    key={key}
                    type="button"
                    role="tab"
                    aria-selected={mode === key}
                    onClick={() => setMode(key)}
                    className={cn(
                      "relative z-10 flex items-center gap-1.5 rounded-full px-3 py-1 transition-colors",
                      mode === key ? "text-ink" : "text-slate-500 hover:text-slate-700",
                    )}
                  >
                    {mode === key && (
                      <motion.span
                        layoutId="role-jd-tab"
                        className="absolute inset-0 -z-10 rounded-full bg-white shadow-sm"
                        transition={{ type: "spring", stiffness: 500, damping: 35 }}
                      />
                    )}
                    <Icon className="size-3.5" aria-hidden /> {label}
                  </button>
                ))}
              </div>
            </div>
            {mode === "paste" ? (
              <>
                <textarea
                  aria-labelledby="role-jd-label"
                  value={jdText}
                  onChange={(e) => setJdText(e.target.value)}
                  rows={10}
                  maxLength={60000}
                  placeholder="Paste the full job description: responsibilities, required skills, experience…"
                  className={cn(inputCls, "scrollbar-thin resize-y leading-relaxed")}
                />
                {role && (
                  <p className="mt-1.5 text-xs text-slate-500">
                    Changing the description re-runs the JD Agent. Renaming alone doesn't.
                  </p>
                )}
              </>
            ) : jdFile ? (
              <SelectedFile
                file={jdFile}
                className="min-h-48"
                onReplace={() => fileInput.current?.click()}
                onRemove={() => setJdFile(null)}
              />
            ) : (
              <DropZone
                className="!min-h-48"
                over={drop.over}
                dropProps={drop.props}
                onBrowse={() => fileInput.current?.click()}
                icon={<Briefcase className="size-6" aria-hidden />}
                title="Drop the job description file"
                hint="PDF, DOCX or TXT"
              />
            )}
            <input
              ref={fileInput}
              type="file"
              accept={ACCEPT}
              className="sr-only"
              tabIndex={-1}
              aria-label="Upload job description file"
              onChange={(e) => {
                pickFile(Array.from(e.target.files ?? []));
                e.target.value = "";
              }}
            />
          </div>

          {error && (
            <motion.p
              initial={{ opacity: 0, y: -4 }}
              animate={{ opacity: 1, y: 0 }}
              role="alert"
              className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-sm text-rose-700"
            >
              {error}
            </motion.p>
          )}
        </form>

        {/* Analyzing overlay */}
        <AnimatePresence>
          {saving === "analyze" && (
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              className="absolute inset-0 grid place-items-center rounded-2xl bg-canvas/85 backdrop-blur-sm"
              role="status"
            >
              <div className="text-center">
                <motion.span
                  className="mx-auto grid size-16 place-items-center rounded-2xl bg-gradient-to-br from-violet-600 to-indigo-600 text-white shadow-xl shadow-violet-500/30"
                  animate={{ rotate: [0, -6, 6, 0], scale: [1, 1.05, 1] }}
                  transition={{ duration: 2, repeat: Infinity, ease: "easeInOut" }}
                >
                  <ScanText className="size-8" aria-hidden />
                </motion.span>
                <p className="mt-4 font-display text-lg font-semibold">JD Agent is reading the role</p>
                <p className="mt-1 text-sm text-slate-500">Extracting required skills, experience and must-haves…</p>
                <div className="mx-auto mt-4 h-1.5 w-48 overflow-hidden rounded-full bg-slate-200">
                  <motion.div
                    className="h-full w-1/3 rounded-full bg-gradient-to-r from-violet-600 to-sky-500"
                    animate={{ x: ["-100%", "300%"] }}
                    transition={{ duration: 1.4, repeat: Infinity, ease: EASE }}
                  />
                </div>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </Modal>
  );
}
