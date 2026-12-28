import {
  Activity, ChevronLeft, ChevronRight, Download, Eye, FileText, PencilLine, Plus, Search, Star, UserPlus,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState, type ChangeEvent } from "react";
import {
  downloadFile, fetchDocumentBlob, taAddDocument, taAddNote, taCandidateApplications, taCandidateStats,
  taCheckDuplicate, taCreateCandidate, taDocumentDownloadUrl, taDocumentPreviewUrl,
  taListCandidates, taSetStatus, taStarCandidate, taUnstarCandidate, taUpdateCandidate, taUploadAndParseCv,
  type TAAddDocumentInput, type TACandidateQuery,
} from "../api";
import { cn } from "../lib/format";
import type {
  TACandidate, TACandidateDraft, TACandidateStats, TADuplicateMatch, TAProfileStatus, TASource,
} from "../types";
import Dropzone from "./Dropzone";
import Modal from "./Modal";
import { useToast } from "./Toast";

const STATUSES: { value: TAProfileStatus; label: string }[] = [
  { value: "new", label: "New" },
  { value: "pending_review", label: "Pending review" },
  { value: "verified", label: "Verified" },
  { value: "incomplete", label: "Incomplete" },
  { value: "archived", label: "Archived" },
];
const SOURCES: { value: TASource; label: string }[] = [
  { value: "linkedin", label: "LinkedIn" }, { value: "naukri", label: "Naukri" }, { value: "indeed", label: "Indeed" },
  { value: "referral", label: "Referral" }, { value: "website", label: "Company website" },
  { value: "email", label: "Email" }, { value: "agency", label: "Agency" }, { value: "walk_in", label: "Walk-in" },
  { value: "other", label: "Other" },
];
const STATUS_BADGE: Record<string, string> = {
  new: "bg-sky-100 text-sky-700", pending_review: "bg-amber-100 text-amber-700",
  verified: "bg-emerald-100 text-emerald-700", incomplete: "bg-slate-200 text-slate-700",
  archived: "bg-rose-100 text-rose-700",
};

interface FormState {
  first_name: string;
  last_name: string;
  email: string;
  phone: string;
  location: string;
  current_company: string;
  current_designation: string;
  total_experience: string;
  notice_period: string;
  source: TASource;
  skills: string;
  profile_status: TAProfileStatus;
}

const blankForm: FormState = {
  first_name: "", last_name: "", email: "", phone: "", location: "", current_company: "",
  current_designation: "", total_experience: "", notice_period: "", source: "other", skills: "",
  profile_status: "pending_review",
};

const formFromDraft = (d: TACandidateDraft): FormState => ({
  ...blankForm,
  first_name: d.first_name, last_name: d.last_name, email: d.email, phone: d.phone, location: d.location,
  current_company: d.current_company, current_designation: d.current_designation,
  total_experience: d.total_experience_years === null ? "" : String(d.total_experience_years),
  skills: d.skills.join(", "), profile_status: "pending_review",
});

const formFromCandidate = (c: TACandidate): FormState => ({
  ...blankForm,
  first_name: c.first_name, last_name: c.last_name, email: c.email, phone: c.phone, location: c.location,
  current_company: c.current_company, current_designation: c.current_designation,
  total_experience: c.total_experience_years === null ? "" : String(c.total_experience_years),
  notice_period: c.notice_period_days === null ? "" : String(c.notice_period_days),
  source: c.source, skills: c.skills.join(", "), profile_status: c.profile_status,
});

const fmtDate = (unix: number) => new Date(unix * 1000).toLocaleDateString();

export default function TACandidatesView() {
  const notify = useToast();
  const [rows, setRows] = useState<TACandidate[]>([]);
  const [total, setTotal] = useState(0);
  const [stats, setStats] = useState<TACandidateStats | null>(null);
  const [loading, setLoading] = useState(true);
  const [q, setQ] = useState("");
  const [skill, setSkill] = useState("");
  const [status, setStatus] = useState("");
  const [starredOnly, setStarredOnly] = useState(false);
  const [sort, setSort] = useState("created");
  const [page, setPage] = useState(1);
  const pageSize = 20;

  const [editor, setEditor] = useState<{ open: boolean; candidate: TACandidate | null }>({ open: false, candidate: null });
  const [detail, setDetail] = useState<{ open: boolean; candidate: TACandidate | null }>({ open: false, candidate: null });
  const [busy, setBusy] = useState("");
  const dupChecked = useRef("");

  const refresh = useCallback(async () => {
    setLoading(true);
    const query: TACandidateQuery = {
      q: q.trim(), skill: skill.trim(), status, starred: starredOnly, sort, page, page_size: pageSize,
    };
    try {
      const [list, summary] = await Promise.all([
        taListCandidates(query),
        taCandidateStats(),
      ]);
      setRows(list.items);
      setTotal(list.total);
      setStats(summary);
    } catch (e) {
      notify({ kind: "error", title: "Couldn't load candidates", body: (e as Error).message });
    } finally {
      setLoading(false);
    }
  }, [notify, q, skill, status, starredOnly, sort, page]);

  useEffect(() => {
    const t = window.setTimeout(refresh, q ? 300 : 0);
    return () => window.clearTimeout(t);
  }, [refresh, q]);

  const openDetail = useCallback((c: TACandidate) => {
    setDetail({ open: true, candidate: c });
  }, []);

  const starToggle = async (c: TACandidate) => {
    try {
      if (starredOnly) await taUnstarCandidate(c.id);
      else await taStarCandidate(c.id);
    } catch (e) {
      notify({ kind: "error", title: "Couldn't update favorites", body: (e as Error).message });
    } finally {
      void refresh();
    }
  };

  // ---------------- editor (manual create / edit / CV upload + review)

  return (
    <section className="mx-auto max-w-6xl px-4 pb-16 pt-8 sm:px-6">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-semibold tracking-tight sm:text-3xl">Talent Acquisition · Candidates</h1>
          <p className="mt-1 text-sm text-slate-500">
            One record per person. Create candidates manually or upload a resume; applications are managed separately.
          </p>
        </div>
        <button type="button" className="btn-primary" onClick={() => setEditor({ open: true, candidate: null })}>
          <UserPlus className="size-4" aria-hidden /> Add candidate
        </button>
      </header>

      <div className="mt-6 grid grid-cols-2 gap-3 sm:grid-cols-4">
        {[
          { label: "Total candidates", value: stats?.total },
          { label: "New this week", value: stats?.new_this_week },
          { label: "Pending verification", value: stats?.pending_verification },
          { label: "Starred", value: stats?.starred },
        ].map((card) => (
          <div key={card.label} className="glass rounded-2xl p-4">
            <p className="text-xs font-medium uppercase tracking-wide text-slate-500">{card.label}</p>
            <p className="mt-1 font-display text-2xl font-semibold tabular-nums">
              {loading && !stats ? "…" : (card.value ?? "–")}
            </p>
          </div>
        ))}
      </div>

      <div className="mt-6 flex flex-wrap items-center gap-2">
        <label className="glass flex items-center gap-2 rounded-full px-3 py-2 text-sm">
          <Search className="size-4 text-slate-400" aria-hidden />
          <input
            value={q}
            onChange={(e) => { setQ(e.target.value); setPage(1); }}
            placeholder="Search name, email, phone, code…"
            aria-label="Search candidates"
            className="w-52 bg-transparent outline-none placeholder:text-slate-400"
          />
        </label>
        <input
          value={skill}
          onChange={(e) => { setSkill(e.target.value); setPage(1); }}
          placeholder="Skill filter"
          aria-label="Filter by skill"
          className="glass w-36 rounded-full px-3 py-2 text-sm outline-none placeholder:text-slate-400"
        />
        <select
          value={status}
          onChange={(e) => { setStatus(e.target.value); setPage(1); }}
          aria-label="Filter by profile status"
          className="glass rounded-full px-3 py-2 text-sm outline-none"
        >
          <option value="">All statuses</option>
          {STATUSES.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
        </select>
        <select
          value={sort}
          onChange={(e) => setSort(e.target.value)}
          aria-label="Sort candidates"
          className="glass rounded-full px-3 py-2 text-sm outline-none"
        >
          <option value="created">Newest first</option>
          <option value="name">Name</option>
          <option value="experience">Experience</option>
          <option value="code">Candidate ID</option>
        </select>
        <label className="glass flex items-center gap-2 rounded-full px-3 py-2 text-sm">
          <input
            type="checkbox"
            checked={starredOnly}
            onChange={(e) => { setStarredOnly(e.target.checked); setPage(1); }}
            aria-label="Show starred candidates only"
          />
          Starred only
        </label>
      </div>

      <div className="glass mt-4 overflow-hidden rounded-2xl">
        <table className="w-full text-left text-sm">
          <thead className="bg-white/70 text-xs uppercase tracking-wide text-slate-500">
            <tr>
              <th scope="col" className="px-3 py-3">Candidate</th>
              <th scope="col" className="px-3 py-3 hidden md:table-cell">Contact</th>
              <th scope="col" className="px-3 py-3 hidden lg:table-cell">Skills</th>
              <th scope="col" className="px-3 py-3">Exp.</th>
              <th scope="col" className="px-3 py-3 hidden xl:table-cell">Company</th>
              <th scope="col" className="px-3 py-3 hidden md:table-cell">Source</th>
              <th scope="col" className="px-3 py-3">Status</th>
              <th scope="col" className="px-3 py-3 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200/70">
            {loading && (
              <tr><td colSpan={8} className="px-3 py-10 text-center text-slate-400" aria-busy="true">Loading candidates…</td></tr>
            )}
            {!loading && !rows.length && (
              <tr>
                <td colSpan={8} className="px-3 py-12 text-center">
                  <p className="font-medium text-slate-600">No candidates yet</p>
                  <p className="mt-1 text-sm text-slate-500">Add one manually, or upload a resume and let AI draft the profile for you.</p>
                </td>
              </tr>
            )}
            {rows.map((c) => (
              <tr key={c.id} className="transition hover:bg-violet-50/40">
                <td className="px-3 py-3">
                  <button type="button" onClick={() => openDetail(c)} className="text-left">
                    <span className="font-semibold">{c.first_name} {c.last_name}</span>
                    <span className="block text-xs text-slate-400">{c.code}</span>
                  </button>
                </td>
                <td className="px-3 py-3 hidden md:table-cell">
                  <span className="block truncate">{c.email}</span>
                  <span className="block text-xs text-slate-400">{c.phone}</span>
                </td>
                <td className="px-3 py-3 hidden lg:table-cell">
                  <span className="block max-w-48 truncate text-xs text-slate-500">{c.skills.join(", ")}</span>
                </td>
                <td className="px-3 py-3 tabular-nums">{c.total_experience_years ?? "–"}</td>
                <td className="px-3 py-3 hidden xl:table-cell">{c.current_company}</td>
                <td className="px-3 py-3 hidden md:table-cell text-xs capitalize text-slate-500">{c.source.replace("_", " ")}</td>
                <td className="px-3 py-3">
                  <span className={cn("rounded-full px-2 py-0.5 text-xs font-medium capitalize",
                    STATUS_BADGE[c.profile_status] ?? "bg-slate-200 text-slate-700")}>
                    {c.profile_status.replace("_", " ")}
                  </span>
                </td>
                <td className="px-3 py-3">
                  <div className="flex items-center justify-end gap-1">
                    <button type="button" aria-label={`${starredOnly ? "Remove star from" : "Star"} ${c.code}`}
                            title={starredOnly ? "Remove star" : "Star"} onClick={() => starToggle(c)}
                            className={cn("rounded-full p-1.5 transition hover:bg-amber-50",
                              starredOnly ? "text-amber-500" : "text-slate-400 hover:text-amber-500")}>
                      <Star className="size-4" aria-hidden fill={starredOnly ? "currentColor" : "none"} />
                    </button>
                    <button type="button" aria-label={`Edit ${c.code}`} title="Edit"
                            onClick={() => setEditor({ open: true, candidate: c })}
                            className="rounded-full p-1.5 text-slate-400 transition hover:bg-violet-50 hover:text-violet-600">
                      <PencilLine className="size-4" aria-hidden />
                    </button>
                    <button type="button" aria-label={`Open ${c.code}`} title="Open profile" onClick={() => openDetail(c)}
                            className="rounded-full p-1.5 text-slate-400 transition hover:bg-violet-50 hover:text-violet-600">
                      <Eye className="size-4" aria-hidden />
                    </button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="flex items-center justify-between border-t border-slate-200/70 px-4 py-3 text-sm text-slate-500">
          <span>{total} candidate{total === 1 ? "" : "s"}</span>
          <span className="flex items-center gap-2">
            <button type="button" disabled={page <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))}
                    aria-label="Previous page" className="glass rounded-full p-2 disabled:opacity-40">
              <ChevronLeft className="size-4" aria-hidden />
            </button>
            <span className="tabular-nums">Page {page}</span>
            <button type="button" disabled={page * pageSize >= total} onClick={() => setPage((p) => p + 1)}
                    aria-label="Next page" className="glass rounded-full p-2 disabled:opacity-40">
              <ChevronRight className="size-4" aria-hidden />
            </button>
          </span>
        </div>
      </div>

      <p className="mt-4 text-xs text-slate-400">
        Star/unstar and profile status live on the candidate record. Job applications are managed by the
        Application Management module and will appear here once connected.
      </p>

      <EditorModalPlaceholder
        editor={editor}
        busy={busy}
        onClose={() => setEditor({ open: false, candidate: null })}
        onSaved={(saved) => {
          setEditor({ open: false, candidate: null });
          notify({ kind: "success", title: editor.candidate ? "Candidate updated" : "Candidate created",
                   body: `${saved.code} · ${saved.first_name} ${saved.last_name}` });
          void refresh();
        }}
        onError={(msg) => notify({ kind: "error", title: "Couldn't save candidate", body: msg })}
        onBusy={setBusy}
        onOpenExisting={(c) => { setEditor({ open: false, candidate: null }); openDetail(c); }}
      />

      <DetailModal
        open={detail.open}
        candidate={detail.candidate}
        onClose={() => { setDetail({ open: false, candidate: null }); void refresh(); }}
        onChanged={(c) => setDetail({ open: true, candidate: c })}
        onError={(msg) => notify({ kind: "error", title: "Couldn't update", body: msg })}
      />
    </section>
  );

  // ------------------------------------------------------------- create / edit form modal

  function EditorModalPlaceholder(props: {
    editor: { open: boolean; candidate: TACandidate | null }; busy: string; onClose: () => void;
    onSaved: (c: TACandidate) => void; onError: (msg: string) => void; onBusy: (s: string) => void;
    onOpenExisting: (c: TACandidate) => void;
  }) {
    return <CandidateFormModal {...props.editor} busy={props.busy} onClose={props.onClose}
                                onSaved={props.onSaved} onError={props.onError} onBusy={props.onBusy}
                                onOpenExisting={props.onOpenExisting} />;
  }

  function CandidateFormModal(props: {
    open: boolean; candidate: TACandidate | null; busy: string; onClose: () => void;
    onSaved: (c: TACandidate) => void; onError: (msg: string) => void; onBusy: (s: string) => void;
    onOpenExisting: (c: TACandidate) => void;
  }) {
    const { open, candidate, busy, onClose, onSaved, onError, onBusy, onOpenExisting } = props;
    const [form, setForm] = useState<FormState>(blankForm);
    const [missing, setMissing] = useState<string[]>([]);
    const [unverified, setUnverified] = useState<string[]>([]);
    const [dup, setDup] = useState<TADuplicateMatch | null>(null);
    const [pendingDoc, setPendingDoc] = useState<TAAddDocumentInput | null>(null);
    const [tab, setTab] = useState<"manual" | "upload">("manual");
    const editMode = candidate !== null;

    useEffect(() => {
      if (!open) return;
      setForm(candidate ? formFromCandidate(candidate) : blankForm);
      setMissing([]); setUnverified([]); setDup(null); setPendingDoc(null); setTab("manual");
    }, [open, candidate]);

    const set = (k: keyof FormState) => (e: ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
      setForm((f) => ({ ...f, [k]: e.target.value }));

    // Backend flags use schema names ("total_experience_years"); map them onto form keys.
    const ALIAS: Record<string, keyof FormState> = { total_experience_years: "total_experience" };
    const flagged = (key: keyof FormState, list: string[]) => {
      const names = [key as string, Object.entries(ALIAS).find(([, v]) => v === key)?.[0]];
      return list.some((n) => names.includes(n));
    };
    const highlight = (key: keyof FormState) =>
      flagged(key, missing) ? "border-rose-300 bg-rose-50/50 focus:border-rose-400"
        : flagged(key, unverified) ? "border-amber-300 bg-amber-50/50"
          : "border-slate-200 bg-white";

    const onCv = async (files: File[]) => {
      const file = files[0];
      if (!file) return;
      try {
        const parsed = await taUploadAndParseCv(file, onBusy);
        setForm(formFromDraft(parsed.draft));
        setMissing(parsed.draft.missing_fields);
        setUnverified(parsed.draft.unverified_fields);
        setDup(parsed.duplicate.match ? parsed.duplicate : null);
        setPendingDoc(parsed.doc);
        setTab("manual");
        notify({
          kind: "info", title: "Resume parsed",
          body: "Review every field, fill the highlighted gaps, then save.",
        });
      } catch (e) {
        onError((e as Error).message);
      } finally {
        onBusy("");
      }
    };

    const save = async () => {
      const email = form.email.trim();
      if (!form.first_name.trim() || !email) {
        onError("First name and email are required.");
        return;
      }
      try {
        onBusy("Checking for duplicates…");
        if (!editMode && dupChecked.current !== email) {
          const check = await taCheckDuplicate(email, form.phone.trim());
          dupChecked.current = email;
          if (check.match === "exact_email" || check.match === "exact_phone") {
            setDup(check);
            onError(`A candidate with this ${check.match === "exact_email" ? "email" : "phone number"} already exists.`);
            return;
          }
        }
        onBusy(editMode ? "Saving changes…" : "Creating candidate…");
        const input = {
          first_name: form.first_name.trim(), last_name: form.last_name.trim(), email,
          phone: form.phone.trim(), alternate_phone: "", location: form.location.trim(),
          current_company: form.current_company.trim(), current_designation: form.current_designation.trim(),
          total_experience_years: form.total_experience === "" ? null : Number(form.total_experience),
          relevant_experience_years: null, notice_period_days: form.notice_period === "" ? null : Number(form.notice_period),
          source: form.source, skills: form.skills.split(",").map((s) => s.trim()).filter(Boolean),
          education: candidate?.education ?? [], experience: candidate?.experience ?? [],
          profile_status: form.profile_status,
        };
        let saved: TACandidate;
        if (editMode && candidate) saved = await taUpdateCandidate(candidate.id, input);
        else saved = await taCreateCandidate(input);
        if (pendingDoc) {
          try { saved = await taAddDocument(saved.id, pendingDoc); } catch { /* resume attach is best-effort */ }
        }
        onSaved(saved);
      } catch (e) {
        onError((e as Error).message);
      } finally {
        onBusy("");
      }
    };

    const field = (label: string, key: keyof FormState, opts: { type?: string; placeholder?: string } = {}) => (
      <label className="block">
        <span className="text-xs font-medium uppercase tracking-wide text-slate-500">{label}</span>
        <input
          value={form[key] as string}
          onChange={set(key)}
          type={opts.type ?? "text"}
          placeholder={opts.placeholder ?? ""}
          data-autofocus={key === "first_name"}
          className={cn("mt-1 w-full rounded-xl border px-3 py-2 text-sm outline-none transition focus:ring-4 focus:ring-violet-500/15",
            highlight(key))}
        />
        {flagged(key, missing) && (
          <span className="mt-1 block text-xs text-rose-600">Not found in the resume — please enter it.</span>
        )}
        {flagged(key, unverified) && (
          <span className="mt-1 block text-xs text-amber-600">Couldn't be verified against the resume — double-check.</span>
        )}
      </label>
    );

    return (
      <Modal open={open} onClose={onClose} locked={!!busy}
             title={editMode ? `Edit ${candidate?.code}` : "Add candidate"}
             description={editMode ? "Update the candidate's profile." : "Fill the form manually, or upload a resume and review the AI-filled draft."}
             footer={
               <>
                 <button type="button" className="btn-ghost" onClick={onClose} disabled={!!busy}>Cancel</button>
                 <button type="button" className="btn-primary" onClick={save} disabled={!!busy}>
                   <Plus className="size-4" aria-hidden /> {busy || (editMode ? "Save changes" : "Confirm and save")}
                 </button>
               </>
             }>
        {dup?.candidate && (
          <div className="mb-4 rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-800">
            <p className="font-semibold">
              {dup.match === "possible" ? "Possible duplicate" : "This candidate already exists"}
            </p>
            <p className="mt-0.5">
              {dup.candidate.code} · {dup.candidate.first_name} {dup.candidate.last_name} · {dup.candidate.email}
            </p>
            <button type="button" className="btn-ghost mt-2" onClick={() => onOpenExisting(dup.candidate!)}>
              Open the existing candidate
            </button>
          </div>
        )}
        {!editMode && (
          <div className="mb-5 flex rounded-full bg-slate-100 p-1 text-sm">
            {(["manual", "upload"] as const).map((t) => (
              <button key={t} type="button" onClick={() => setTab(t)}
                      className={cn("flex-1 rounded-full px-3 py-1.5 transition",
                        tab === t ? "bg-white font-semibold shadow-sm" : "text-slate-500 hover:text-ink")}>
                {t === "manual" ? "Fill manually" : "Upload resume"}
              </button>
            ))}
          </div>
        )}
        {!editMode && tab === "upload" && (
          <div className="mb-5">
            <Dropzone accept=".pdf,.docx,.txt" title="Drop a resume or click to choose"
                      hint="PDF, DOCX or TXT up to 10 MB. Nothing is saved until you confirm."
                      onFiles={onCv} />
          </div>
        )}
        <div className="grid gap-4 sm:grid-cols-2">
          {field("First name", "first_name")}
          {field("Last name", "last_name")}
          {field("Email", "email", { type: "email" })}
          {field("Phone", "phone")}
          {field("Current location", "location")}
          {field("Current company", "current_company")}
          {field("Current designation", "current_designation")}
          {field("Total experience (years)", "total_experience", { type: "number" })}
          {field("Notice period (days)", "notice_period", { type: "number" })}
          <label className="block">
            <span className="text-xs font-medium uppercase tracking-wide text-slate-500">Source</span>
            <select value={form.source} onChange={set("source")}
                    className="mt-1 w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm outline-none">
              {SOURCES.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
            </select>
          </label>
          <label className="block sm:col-span-2">
            <span className="text-xs font-medium uppercase tracking-wide text-slate-500">Skills (comma separated)</span>
            <input value={form.skills} onChange={set("skills")} placeholder="Python, AWS, PostgreSQL"
                   className="mt-1 w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm outline-none" />
          </label>
          {editMode && (
            <label className="block">
              <span className="text-xs font-medium uppercase tracking-wide text-slate-500">Profile status</span>
              <select value={form.profile_status} onChange={set("profile_status")}
                      className="mt-1 w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm outline-none">
                {STATUSES.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
              </select>
            </label>
          )}
        </div>
      </Modal>
    );
  }

  // ------------------------------------------------------------- detail modal

  function DetailModal(props: {
    open: boolean; candidate: TACandidate | null; onClose: () => void;
    onChanged: (c: TACandidate) => void; onError: (msg: string) => void;
  }) {
    const [tab, setTab] = useState<"overview" | "resume" | "notes" | "activity" | "applications">("overview");
    const [note, setNote] = useState("");
    const [apps, setApps] = useState<{ items: Record<string, unknown>[]; message: string } | null>(null);
    const { open, onClose, onChanged, onError } = props;
    const candidate = props.candidate;

    const resumeDoc = candidate
      ? candidate.documents.filter((d) => d.kind === "resume").slice(-1)[0] ?? candidate.documents[0]
      : undefined;

    useEffect(() => { if (!open) { setTab("overview"); setNote(""); setApps(null); } }, [open]);
    useEffect(() => {
      if (!open || !candidate || apps) return;
      taCandidateApplications(candidate.id).then(setApps).catch(() => setApps({ items: [], message: "Unavailable." }));
    }, [open, candidate, apps]);

    if (!candidate) return null;
    const changeStatus = async (value: TAProfileStatus) => {
      try { onChanged(await taSetStatus(candidate.id, value)); } catch (e) { onError((e as Error).message); }
    };
    const addNote = async () => {
      if (!note.trim()) return;
      try { onChanged(await taAddNote(candidate.id, note.trim())); setNote(""); }
      catch (e) { onError((e as Error).message); }
    };
    const preview = async (docId: string, name: string) => {
      try {
        const blob = await fetchDocumentBlob(taDocumentPreviewUrl(candidate.id, docId));
        const href = URL.createObjectURL(blob);
        window.open(href, "_blank", "noopener");
        window.setTimeout(() => URL.revokeObjectURL(href), 60_000);
      } catch (e) { onError(`${name}: ${(e as Error).message}`); }
    };

    return (
      <Modal open={open} onClose={onClose} size="xl"
             title={`${candidate.first_name} ${candidate.last_name}`}
             description={`${candidate.code} · created ${fmtDate(candidate.created_at)} · updated ${fmtDate(candidate.updated_at)}`}>
        <div className="mb-4 flex flex-wrap items-center gap-2 text-sm">
          <select value={candidate.profile_status} onChange={(e) => changeStatus(e.target.value as TAProfileStatus)}
                  aria-label="Profile status" className="glass rounded-full px-3 py-1.5 outline-none">
            {STATUSES.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
          </select>
          <button type="button" className="btn-ghost" onClick={() => { setDetail({ open: false, candidate: null }); setEditor({ open: true, candidate }); }}>
            <PencilLine className="size-4" aria-hidden /> Edit
          </button>
        </div>
        <div className="mb-4 flex gap-1 overflow-x-auto text-sm">
          {([["overview", "Overview"], ["resume", "Resume & documents"], ["notes", `Notes (${candidate.notes.length})`],
             ["activity", "Activity"], ["applications", "Applications"]] as const).map(([key, label]) => (
            <button key={key} type="button" onClick={() => setTab(key)}
                    className={cn("rounded-full px-3 py-1.5 whitespace-nowrap transition",
                      tab === key ? "bg-ink text-white" : "text-slate-600 hover:bg-slate-100")}>
              {label}
            </button>
          ))}
        </div>

        {tab === "overview" && (
          <dl className="grid gap-x-8 gap-y-3 sm:grid-cols-2">
            {([
              ["Email", candidate.email], ["Phone", candidate.phone || "—"],
              ["Location", candidate.location || "—"],
              ["Current company", candidate.current_company || "—"],
              ["Designation", candidate.current_designation || "—"],
              ["Total experience", candidate.total_experience_years === null ? "—" : `${candidate.total_experience_years} yrs`],
              ["Notice period", candidate.notice_period_days === null ? "—" : `${candidate.notice_period_days} days`],
              ["Source", candidate.source.replace("_", " ")],
              ["Skills", candidate.skills.join(", ") || "—"],
              ["Education", candidate.education.map((e) => `${e.qualification}${e.university ? ` · ${e.university}` : ""}`).join("; ") || "—"],
            ] as const).map(([k, v]) => (
              <div key={k}><dt className="text-xs uppercase tracking-wide text-slate-400">{k}</dt>
                <dd className="mt-0.5 text-sm">{v}</dd></div>
            ))}
          </dl>
        )}

        {tab === "resume" && (
          <div className="space-y-3">
            {candidate.documents.length === 0 && (
              <p className="text-sm text-slate-500">No documents uploaded yet.</p>
            )}
            {candidate.documents.map((d) => (
              <div key={d.id} className="glass flex items-center justify-between rounded-xl px-4 py-3 text-sm">
                <span className="flex items-center gap-2">
                  <FileText className="size-4 text-slate-400" aria-hidden />
                  {d.name}
                  <span className="text-xs text-slate-400">{fmtDate(d.uploaded_at)} · {Math.ceil(d.file_size / 1024)} KB</span>
                </span>
                <span className="flex gap-2">
                  <button type="button" className="btn-ghost" onClick={() => preview(d.id, d.name)}>
                    <Eye className="size-4" aria-hidden /> Preview
                  </button>
                  <button type="button" className="btn-ghost"
                          onClick={() => void downloadFile(taDocumentDownloadUrl(candidate.id, d.id), d.name)}>
                    <Download className="size-4" aria-hidden /> Download
                  </button>
                </span>
              </div>
            ))}
            {resumeDoc && <p className="text-xs text-slate-400">The newest resume is marked as the current one.</p>}
          </div>
        )}

        {tab === "notes" && (
          <div className="space-y-4">
            <div className="flex gap-2">
              <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Add an internal HR note…"
                     aria-label="New note" className="flex-1 rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm outline-none" />
              <button type="button" className="btn-primary" onClick={addNote}>Add</button>
            </div>
            {candidate.notes.length === 0 && <p className="text-sm text-slate-500">No notes yet.</p>}
            {[...candidate.notes].reverse().map((n) => (
              <div key={n.id} className="glass rounded-xl px-4 py-3 text-sm">
                <p>{n.note}</p>
                <p className="mt-1 text-xs text-slate-400">{n.created_by} · {fmtDate(n.created_at)}</p>
              </div>
            ))}
          </div>
        )}

        {tab === "activity" && (
          <ol className="space-y-2">
            {[...candidate.activity].reverse().map((a) => (
              <li key={a.id} className="glass flex items-start gap-2 rounded-xl px-4 py-2 text-sm">
                <Activity className="mt-0.5 size-4 shrink-0 text-slate-400" aria-hidden />
                <span><strong className="capitalize">{a.action.replace("_", " ")}</strong> — {a.detail || ""}
                  <span className="block text-xs text-slate-400">{a.performed_by} · {fmtDate(a.created_at)}</span></span>
              </li>
            ))}
          </ol>
        )}

        {tab === "applications" && (
          <div className="text-sm text-slate-600">
            <p>{apps?.message}</p>
            <p className="mt-2 text-xs text-slate-400">
              Applications and their progress timelines are owned by the Application Management module and will be
              listed here once that module is connected.
            </p>
          </div>
        )}
      </Modal>
    );
  }
}
