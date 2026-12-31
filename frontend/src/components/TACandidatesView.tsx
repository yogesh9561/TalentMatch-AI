import {
  Activity, Briefcase, ChevronLeft, ChevronRight, CircleCheck, CircleDashed, Download, Eye, FileText,
  PencilLine, Plus, Search, Star, Trash2, UserPlus,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState, type ChangeEvent } from "react";
import {
  downloadFile, fetchDocumentBlob, taAddDocument, taAddNote, taBulkAssign, taCandidateApplications,
  taCandidateStats, taCheckDuplicate, taCreateCandidate, taDeleteCandidate, taDocumentDownloadUrl, taDocumentPreviewUrl,
  taFavoriteIds, taListCandidates, taListOpenJobs, taStarCandidate, taUnstarCandidate,
  taUpdateCandidate, taUploadAndParseCv, uploadFiles, type TAAddDocumentInput, type TACandidateQuery,
} from "../api";
import { cn } from "../lib/format";
import type {
  TACandidate, TACandidateDraft, TACandidateStats, TADuplicateMatch, TAGender, TAJobLite, TASource,
} from "../types";
import ConfirmDialog from "./ConfirmDialog";
import Dropzone from "./Dropzone";
import Modal from "./Modal";
import { useToast } from "./Toast";

const SOURCES: { value: TASource; label: string }[] = [
  { value: "linkedin", label: "LinkedIn" }, { value: "naukri", label: "Naukri" }, { value: "indeed", label: "Indeed" },
  { value: "referral", label: "Referral" }, { value: "website", label: "Company website" },
  { value: "email", label: "Email" }, { value: "agency", label: "Agency" }, { value: "walk_in", label: "Walk-in" },
  { value: "other", label: "Other" },
];
const GENDERS: { value: TAGender; label: string }[] = [
  { value: "unspecified", label: "Prefer not to say" }, { value: "male", label: "Male" },
  { value: "female", label: "Female" }, { value: "other", label: "Other" },
];
/** Pipeline stages the Application Management module owns; shown as filters, wired when it merges. */
const STAGES: { value: string; label: string }[] = [
  { value: "", label: "All" },
  { value: "applied", label: "Applied" }, { value: "screening", label: "Screening" },
  { value: "shortlisted", label: "Shortlisted" }, { value: "interview", label: "Under interview" },
  { value: "offer", label: "Offer" }, { value: "hired", label: "Hired" },
  { value: "rejected", label: "Rejected" }, { value: "withdrawn", label: "Withdrawn" },
];

interface FormState {
  first_name: string;
  last_name: string;
  email: string;
  phone: string;
  alternate_phone: string;
  location: string;
  current_company: string;
  current_designation: string;
  total_experience: string;
  relevant_experience: string;
  notice_period: string;
  date_of_birth: string;
  gender: TAGender;
  current_salary: string;
  expected_salary: string;
  linkedin_url: string;
  github_url: string;
  portfolio_url: string;
  source: TASource;
  skills: string;
}

const blankForm: FormState = {
  first_name: "", last_name: "", email: "", phone: "", alternate_phone: "", location: "",
  current_company: "", current_designation: "", total_experience: "", relevant_experience: "",
  notice_period: "", date_of_birth: "", gender: "unspecified", current_salary: "", expected_salary: "",
  linkedin_url: "", github_url: "", portfolio_url: "", source: "other", skills: "",
};

const numOrNull = (s: string) => (s.trim() === "" ? null : Number(s));

const formFromDraft = (d: TACandidateDraft): FormState => ({
  ...blankForm,
  first_name: d.first_name, last_name: d.last_name, email: d.email, phone: d.phone, location: d.location,
  current_company: d.current_company, current_designation: d.current_designation,
  total_experience: d.total_experience_years === null ? "" : String(d.total_experience_years),
  linkedin_url: d.linkedin_url ?? "", github_url: d.github_url ?? "",
  skills: d.skills.join(", "),
});

const formFromCandidate = (c: TACandidate): FormState => ({
  ...blankForm,
  first_name: c.first_name, last_name: c.last_name, email: c.email, phone: c.phone,
  alternate_phone: c.alternate_phone, location: c.location, current_company: c.current_company,
  current_designation: c.current_designation,
  total_experience: c.total_experience_years === null ? "" : String(c.total_experience_years),
  relevant_experience: c.relevant_experience_years === null ? "" : String(c.relevant_experience_years),
  notice_period: c.notice_period_days === null ? "" : String(c.notice_period_days),
  date_of_birth: c.date_of_birth, gender: c.gender,
  current_salary: c.current_salary === null ? "" : String(c.current_salary),
  expected_salary: c.expected_salary === null ? "" : String(c.expected_salary),
  linkedin_url: c.linkedin_url, github_url: c.github_url, portfolio_url: c.portfolio_url,
  source: c.source, skills: c.skills.join(", "),
});

const fmtDate = (unix: number) =>
  new Date(unix * 1000).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

export default function TACandidatesView() {
  const notify = useToast();
  const [rows, setRows] = useState<TACandidate[]>([]);
  const [total, setTotal] = useState(0);
  const [stats, setStats] = useState<TACandidateStats | null>(null);
  const [favIds, setFavIds] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [q, setQ] = useState("");
  const [skill, setSkill] = useState("");
  const [stage, setStage] = useState("");
  const [starredOnly, setStarredOnly] = useState(false);
  const [sort, setSort] = useState("created");
  const [page, setPage] = useState(1);
  const pageSize = 20;
  const [selected, setSelected] = useState<Set<string>>(new Set());

  const [editor, setEditor] = useState<{ open: boolean; candidate: TACandidate | null }>({ open: false, candidate: null });
  const [detail, setDetail] = useState<{ open: boolean; candidate: TACandidate | null }>({ open: false, candidate: null });
  const [assign, setAssign] = useState<{ open: boolean; ids: string[] }>({ open: false, ids: [] });
  const [busy, setBusy] = useState("");
  const [toDelete, setToDelete] = useState<TACandidate[]>([]);
  const [deleting, setDeleting] = useState(false);

  const refresh = useCallback(async () => {
    setLoading(true);
    const query: TACandidateQuery = {
      q: q.trim(), skill: skill.trim(), stage, starred_only: starredOnly, sort, page, page_size: pageSize,
    };
    try {
      const [list, summary, favs] = await Promise.all([
        taListCandidates(query), taCandidateStats(), taFavoriteIds(),
      ]);
      setRows(list.items);
      setTotal(list.total);
      setStats(summary);
      setFavIds(favs);
      setSelected((prev) => new Set([...prev].filter((id) => list.items.some((c) => c.id === id))));
    } catch (e) {
      notify({ kind: "error", title: "Couldn't load candidates", body: (e as Error).message });
    } finally {
      setLoading(false);
    }
  }, [notify, q, skill, stage, starredOnly, sort, page]);

  useEffect(() => {
    const t = window.setTimeout(refresh, q ? 300 : 0);
    return () => window.clearTimeout(t);
  }, [refresh, q]);

  const openDetail = useCallback((c: TACandidate) => setDetail({ open: true, candidate: c }), []);

  const starToggle = async (c: TACandidate) => {
    const starred = favIds.includes(c.id);
    // Optimistic: flip the star and the "Starred" card immediately, roll back if the request fails.
    const apply = (on: boolean) => {
      setFavIds((ids) => (on ? (ids.includes(c.id) ? ids : [...ids, c.id]) : ids.filter((i) => i !== c.id)));
      setStats((s) => (s ? { ...s, starred: Math.max(0, s.starred + (on ? 1 : -1)) } : s));
    };
    apply(!starred);
    try {
      if (starred) await taUnstarCandidate(c.id);
      else await taStarCandidate(c.id);
      // In "Starred only" view, an unstarred row must leave the list.
      if (starredOnly) void refresh();
    } catch (e) {
      apply(starred);
      notify({ kind: "error", title: "Couldn't update favorites", body: (e as Error).message });
    }
  };

  const confirmDelete = async () => {
    if (!toDelete.length) return;
    const targets = toDelete;
    setDeleting(true);
    const results = await Promise.allSettled(targets.map((c) => taDeleteCandidate(c.id)));
    const removed = targets.filter((_, i) => results[i].status === "fulfilled");
    const failed = results.find((r): r is PromiseRejectedResult => r.status === "rejected");
    const gone = new Set(removed.map((c) => c.id));
    if (removed.length) {
      const weekAgo = Date.now() / 1000 - 7 * 86400;
      const starredGone = removed.filter((c) => favIds.includes(c.id)).length;
      const recentGone = removed.filter((c) => c.created_at >= weekAgo).length;
      setRows((rs) => rs.filter((r) => !gone.has(r.id)));
      setTotal((t) => Math.max(0, t - removed.length));
      setFavIds((ids) => ids.filter((i) => !gone.has(i)));
      setSelected((s) => new Set([...s].filter((id) => !gone.has(id))));
      setStats((s) => s && {
        ...s,
        total: Math.max(0, s.total - removed.length),
        starred: Math.max(0, s.starred - starredGone),
        new_this_week: Math.max(0, s.new_this_week - recentGone),
      });
      notify({
        kind: "success",
        title: removed.length === 1 ? "Candidate deleted" : `${removed.length} candidates deleted`,
        body: removed.length === 1
          ? `${removed[0].first_name} ${removed[0].last_name} (${removed[0].code}) was removed.`
          : removed.map((c) => `${c.first_name} ${c.last_name}`).join(", "),
      });
    }
    if (failed) {
      notify({ kind: "error", title: `Couldn't delete ${targets.length - removed.length} candidate(s)`,
               body: (failed.reason as Error).message });
    }
    setToDelete([]);
    setDeleting(false);
    if (removed.length === rows.length && page > 1) setPage((p) => p - 1);
    else void refresh();
  };

  const toggleRow = (id: string) =>
    setSelected((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });

  const allShownSelected = rows.length > 0 && rows.every((c) => selected.has(c.id));
  const toggleAll = () =>
    setSelected((s) => {
      const n = new Set(s);
      if (allShownSelected) rows.forEach((c) => n.delete(c.id));
      else rows.forEach((c) => n.add(c.id));
      return n;
    });

  return (
    <section className="mx-auto max-w-7xl px-4 pb-16 pt-8 sm:px-6">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-semibold tracking-tight sm:text-3xl">Talent Acquisition · Candidates</h1>
          <p className="mt-1 text-sm text-slate-500">
            One record per person. Create manually or upload a resume; assign one or many candidates to a job at once.
          </p>
        </div>
        <div className="flex gap-2">
          <button type="button" className="btn-primary" onClick={() => setEditor({ open: true, candidate: null })}>
            <UserPlus className="size-4" aria-hidden /> Add candidate
          </button>
        </div>
      </header>

      <div className="mt-6 grid grid-cols-3 gap-3">
        {[
          { label: "Total candidates", value: stats?.total },
          { label: "New this week", value: stats?.new_this_week },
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

      <div className="mt-4 flex flex-wrap gap-1.5">
        {STAGES.map((s) => (
          <button key={s.value || "all"} type="button"
                  onClick={() => { setStage(s.value); setPage(1); }}
                  className={cn("rounded-full px-3 py-1.5 text-sm transition",
                    stage === s.value ? "bg-ink text-white shadow-sm" : "glass text-slate-600 hover:text-ink")}>
            {s.label}
          </button>
        ))}
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-2">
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

      {selected.size > 0 && (
        <div className="mt-3 flex flex-wrap items-center gap-3 rounded-2xl border border-violet-200 bg-violet-50/70 px-4 py-3 text-sm">
          <strong className="tabular-nums">{selected.size} selected</strong>
          <button type="button" className="btn-primary"
                  onClick={() => setAssign({ open: true, ids: [...selected] })}>
            <Briefcase className="size-4" aria-hidden /> Assign to job
          </button>
          <button type="button" onClick={() => setToDelete(rows.filter((c) => selected.has(c.id)))}
                  className="inline-flex items-center gap-2 rounded-full bg-rose-600 px-4 py-2 text-sm font-semibold text-white shadow-sm transition hover:bg-rose-700">
            <Trash2 className="size-4" aria-hidden /> Delete selected
          </button>
          <button type="button" className="btn-ghost" onClick={() => setSelected(new Set())}>
            Clear selection
          </button>
        </div>
      )}

      <div className="glass mt-4 overflow-hidden rounded-2xl">
        <div className="scrollbar-thin overflow-x-auto">
        <table className="w-full min-w-[56rem] text-left text-sm">
          <thead className="bg-white/70 text-xs uppercase tracking-wide text-slate-500">
            <tr>
              <th scope="col" className="px-3 py-3">
                <input type="checkbox" checked={allShownSelected} onChange={toggleAll}
                       aria-label="Select all candidates on this page" />
              </th>
              <th scope="col" className="whitespace-nowrap px-3 py-3">Candidate</th>
              <th scope="col" className="px-3 py-3 hidden md:table-cell">Contact</th>
              <th scope="col" className="px-3 py-3 hidden lg:table-cell">Skills</th>
              <th scope="col" className="px-3 py-3">Exp.</th>
              <th scope="col" className="px-3 py-3 hidden xl:table-cell">Company</th>
              <th scope="col" className="px-3 py-3 hidden 2xl:table-cell">Source</th>
              <th scope="col" className="px-3 py-3 hidden md:table-cell">Resume</th>
              <th scope="col" className="whitespace-nowrap px-4 py-3 text-center">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200/70">
            {loading && (
              <tr><td colSpan={9} className="px-3 py-10 text-center text-slate-400" aria-busy="true">Loading candidates…</td></tr>
            )}
            {!loading && !rows.length && (
              <tr>
                <td colSpan={9} className="px-3 py-12 text-center">
                  <p className="font-medium text-slate-600">
                    {stage ? `No candidates in “${STAGES.find((s) => s.value === stage)?.label}” yet` : "No candidates yet"}
                  </p>
                  <p className="mt-1 text-sm text-slate-500">
                    {stage
                      ? "Stage filters fill in when the Application Management module connects."
                      : "Add one manually, or upload a resume to create the first candidate."}
                  </p>
                </td>
              </tr>
            )}
            {rows.map((c) => {
              const starred = favIds.includes(c.id);
              const resume = c.documents.filter((d) => d.kind === "resume").slice(-1)[0];
              return (
                <tr key={c.id} onClick={() => openDetail(c)}
                    className="cursor-pointer transition hover:bg-violet-50/40">
                  <td className="px-3 py-3" onClick={(e) => e.stopPropagation()}>
                    <input type="checkbox" checked={selected.has(c.id)} onChange={() => toggleRow(c.id)}
                           aria-label={`Select ${c.code}`} />
                  </td>
                  <td className="whitespace-nowrap px-3 py-3">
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
                  <td className="px-3 py-3 hidden 2xl:table-cell text-xs capitalize text-slate-500">{c.source.replace("_", " ")}</td>
                  <td className="px-3 py-3 hidden md:table-cell" onClick={(e) => e.stopPropagation()}>
                    {resume && (
                      <button type="button" className="btn-ghost"
                              onClick={() => void openResumePreview(c, resume.id, resume.name, notify)}>
                        <FileText className="size-4" aria-hidden /> View
                      </button>
                    )}
                  </td>
                  <td className="whitespace-nowrap px-4 py-3" onClick={(e) => e.stopPropagation()}>
                    <div className="flex items-center justify-center gap-1.5">
                      <button type="button" aria-label={`${starred ? "Remove star from" : "Star"} ${c.code}`}
                              title={starred ? "Remove star" : "Star"} onClick={() => starToggle(c)}
                              className={cn("rounded-full p-1.5 transition hover:bg-amber-50",
                                starred ? "text-amber-500" : "text-slate-400 hover:text-amber-500")}>
                        <Star className="size-4" aria-hidden fill={starred ? "currentColor" : "none"} />
                      </button>
                      <button type="button" aria-label={`Edit ${c.code}`} title="Edit"
                              onClick={() => setEditor({ open: true, candidate: c })}
                              className="rounded-full p-1.5 text-slate-400 transition hover:bg-violet-50 hover:text-violet-600">
                        <PencilLine className="size-4" aria-hidden />
                      </button>
                      <button type="button" aria-label={`Delete ${c.code}`} title="Delete" onClick={() => setToDelete([c])}
                              className="rounded-full p-1.5 text-slate-400 transition hover:bg-rose-50 hover:text-rose-600">
                        <Trash2 className="size-4" aria-hidden />
                      </button>
                      <button type="button" aria-label={`View profile of ${c.first_name} ${c.last_name}`}
                              onClick={() => openDetail(c)}
                              className="ml-2 inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-violet-200 bg-white px-4 py-2 text-sm font-semibold text-violet-700 shadow-sm transition hover:bg-violet-50">
                        <Eye className="size-4" aria-hidden /> View profile
                      </button>
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        </div>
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

      <CandidateFormModal
        open={editor.open}
        candidate={editor.candidate}
        busy={busy}
        onClose={() => setEditor({ open: false, candidate: null })}
        onSaved={(saved) => {
          setEditor({ open: false, candidate: null });
          notify({ kind: "success",
                   title: `${saved.first_name} ${saved.last_name} ${editor.candidate ? "updated" : "created"} successfully`,
                   body: editor.candidate ? `${saved.code} was updated.`
                                          : `Candidate profile ${saved.code} was created for ${saved.email}.` });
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
        onAssign={(c) => { setDetail({ open: false, candidate: null }); setAssign({ open: true, ids: [c.id] }); }}
        onEdit={(c) => { setDetail({ open: false, candidate: null }); setEditor({ open: true, candidate: c }); }}
      />

      <ConfirmDialog
        open={toDelete.length > 0}
        danger
        busy={deleting}
        title={toDelete.length > 1 ? `Delete ${toDelete.length} candidates?` : "Delete this candidate?"}
        description={toDelete.length === 1
          ? `${toDelete[0].first_name} ${toDelete[0].last_name} (${toDelete[0].code}) and their resume, notes and activity will be permanently removed. This can't be undone.`
          : toDelete.length > 1
            ? <>
                <p>These candidates, with their resumes, notes and activity, will be permanently removed. This can't be undone.</p>
                <ul className="mt-2 max-h-40 list-disc overflow-auto pl-5">
                  {toDelete.map((c) => <li key={c.id}>{c.first_name} {c.last_name} · {c.code}</li>)}
                </ul>
              </>
            : undefined}
        confirmLabel={toDelete.length > 1 ? "Yes, delete all" : "Yes, delete"}
        onConfirm={() => void confirmDelete()}
        onCancel={() => setToDelete([])}
      />

      <AssignToJobModal
        open={assign.open}
        candidateIds={assign.ids}
        onClose={() => setAssign({ open: false, ids: [] })}
        onDone={() => { setAssign({ open: false, ids: [] }); setSelected(new Set()); void refresh(); }}
        onError={(msg) => notify({ kind: "error", title: "Assignment failed", body: msg })}
      />
    </section>
  );
}

async function openResumePreview(c: TACandidate, docId: string, name: string,
                                 notify: (t: { kind: "error" | "success" | "info"; title: string; body?: string }) => void) {
  try {
    const blob = await fetchDocumentBlob(taDocumentPreviewUrl(c.id, docId));
    const href = URL.createObjectURL(blob);
    window.open(href, "_blank", "noopener");
    window.setTimeout(() => URL.revokeObjectURL(href), 60_000);
  } catch (e) {
    notify({ kind: "error", title: "Preview failed", body: `${name}: ${(e as Error).message}` });
  }
}

// ------------------------------------------------------------- create / edit form modal

function CandidateFormModal(props: {
  open: boolean; candidate: TACandidate | null; busy: string; onClose: () => void;
  onSaved: (c: TACandidate) => void; onError: (msg: string) => void; onBusy: (s: string) => void;
  onOpenExisting: (c: TACandidate) => void;
}) {
  const { open, candidate, busy, onClose, onSaved, onError, onBusy, onOpenExisting } = props;
  const notify = useToast();
  const dupChecked = useRef("");
  const [form, setForm] = useState<FormState>(blankForm);
  const [missing, setMissing] = useState<string[]>([]);
  const [unverified, setUnverified] = useState<string[]>([]);
  const [dup, setDup] = useState<TADuplicateMatch | null>(null);
  const [pendingDoc, setPendingDoc] = useState<TAAddDocumentInput | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const editMode = candidate !== null;

  useEffect(() => {
    if (!open) return;
    setConfirmOpen(false);
    setForm(candidate ? formFromCandidate(candidate) : blankForm);
    setMissing([]); setUnverified([]); setDup(null); setPendingDoc(null);
  }, [open, candidate]);

  const set = (k: keyof FormState) => (e: ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
    setForm((f) => ({ ...f, [k]: e.target.value }));

  const ALIAS: Record<string, keyof FormState> = { total_experience_years: "total_experience" };
  const flagged = (key: keyof FormState, list: string[]) => {
    const names = [key as string, Object.entries(ALIAS).find(([, v]) => v === key)?.[0]];
    return list.some((n) => names.includes(n));
  };
  const highlight = (key: keyof FormState) =>
    flagged(key, missing) ? "border-rose-300 bg-rose-50/50 focus:border-rose-400"
      : flagged(key, unverified) ? "border-amber-300 bg-amber-50/50"
        : "border-slate-200 bg-white";

  const checkEmailDup = async () => {
    const email = form.email.trim();
    if (!email.includes("@")) return;
    if (candidate && email.toLowerCase() === candidate.email.trim().toLowerCase()) { setDup(null); return; }
    try {
      const check = await taCheckDuplicate(email, form.phone.trim(),
                                           `${form.first_name} ${form.last_name}`.trim());
      setDup(check.match ? check : null);
    } catch { /* transient network error: the submit-time check still guards */ }
  };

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
      notify({ kind: "info", title: "Resume parsed", body: "Review every field, fill the highlighted gaps, then save." });
    } catch (e) {
      onError((e as Error).message);
    } finally {
      onBusy("");
    }
  };

  const attachResume = async (files: File[]) => {
    if (!candidate || !files[0]) return;
    try {
      onBusy("Uploading resume…");
      const [ref] = await uploadFiles([files[0]]);
      const doc: TAAddDocumentInput = { name: ref.filename, storage_key: ref.key, file_type: files[0].type,
                                        file_size: files[0].size, kind: "resume" };
      const saved = await taAddDocument(candidate.id, doc);
      onSaved(saved);
    } catch (e) {
      onError((e as Error).message);
    } finally {
      onBusy("");
    }
  };

  /** Step 1: validate, then ask "are you sure?". Cancel there returns to the filled-in form. */
  const requestSave = () => {
    if (!form.first_name.trim() || !form.email.trim()) {
      onError("First name and email are required.");
      return;
    }
    if (!editMode && !pendingDoc) {
      onError("A resume is required. Upload the candidate's CV first — the form cannot be submitted without it.");
      return;
    }
    setConfirmOpen(true);
  };

  /** Step 2: runs only after the user confirms. */
  const save = async () => {
    setConfirmOpen(false);
    const email = form.email.trim();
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
        phone: form.phone.trim(), alternate_phone: form.alternate_phone.trim(), location: form.location.trim(),
        current_company: form.current_company.trim(), current_designation: form.current_designation.trim(),
        total_experience_years: numOrNull(form.total_experience),
        relevant_experience_years: numOrNull(form.relevant_experience),
        notice_period_days: numOrNull(form.notice_period),
        date_of_birth: form.date_of_birth, gender: form.gender,
        current_salary: numOrNull(form.current_salary), expected_salary: numOrNull(form.expected_salary),
        linkedin_url: form.linkedin_url.trim(), github_url: form.github_url.trim(),
        portfolio_url: form.portfolio_url.trim(),
        source: form.source,
        skills: form.skills.split(",").map((s) => s.trim()).filter(Boolean),
        education: candidate?.education ?? [], experience: candidate?.experience ?? [],
        resume: !editMode ? pendingDoc ?? undefined : undefined,
      };
      let saved: TACandidate;
      if (editMode && candidate) saved = await taUpdateCandidate(candidate.id, input);
      else saved = await taCreateCandidate(input);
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
    <>
    <Modal open={open} onClose={onClose} locked={!!busy || confirmOpen} size="xl"
           title={editMode ? `Edit ${candidate?.code}` : "Add candidate"}
           description={editMode ? "Update the candidate's profile, or attach a new resume."
                                  : "Upload the resume (required), review the AI-filled draft, complete the fields, then create."}
           footer={
             <>
               <button type="button" className="btn-ghost" onClick={onClose} disabled={!!busy}>Cancel</button>
               <button type="button" className="btn-primary" onClick={requestSave}
                       disabled={!!busy || (!editMode && !pendingDoc)}>
                 <Plus className="size-4" aria-hidden /> {busy || (editMode ? "Save changes" : "Submit and create")}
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
        <div className="mb-5">
          <Dropzone accept=".pdf,.docx,.txt"
                    title={pendingDoc ? `Resume attached: ${pendingDoc.name} — drop another file to replace it`
                                      : "Upload the candidate's resume (required)"}
                    hint="PDF, DOCX or TXT up to 10 MB. The AI fills the form from it; nothing is saved until you submit."
                    onFiles={onCv} />
          {!pendingDoc && (
            <p className="mt-2 text-xs font-medium text-rose-600">
              A resume is required — the candidate cannot be created without it.
            </p>
          )}
        </div>
      )}
      {editMode && (
        <div className="mb-5">
          <Dropzone accept=".pdf,.docx,.txt" title="Attach or replace this candidate's resume"
                    hint="The previous resume is kept as an older version." compact onFiles={attachResume} />
        </div>
      )}
      <div className="grid gap-4 sm:grid-cols-2">
        {field("First name", "first_name")}
        {field("Last name", "last_name")}
        <label className="block">
          <span className="text-xs font-medium uppercase tracking-wide text-slate-500">Email</span>
          <input
            value={form.email}
            onChange={set("email")}
            onBlur={checkEmailDup}
            type="email"
            data-autofocus={false}
            className={cn("mt-1 w-full rounded-xl border px-3 py-2 text-sm outline-none transition focus:ring-4 focus:ring-violet-500/15",
              dup?.candidate ? "border-amber-300 bg-amber-50/50" : highlight("email"))}
          />
          {dup?.candidate && (
            <span className="mt-1 block text-xs text-amber-700">
              Already exists: {dup.candidate.first_name} {dup.candidate.last_name} · {dup.candidate.code} · {dup.candidate.email}
            </span>
          )}
        </label>
        {field("Phone", "phone")}
        {field("Alternate phone", "alternate_phone")}
        {field("Date of birth", "date_of_birth", { type: "date" })}
        <label className="block">
          <span className="text-xs font-medium uppercase tracking-wide text-slate-500">Gender</span>
          <select value={form.gender} onChange={set("gender")}
                  className="mt-1 w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm outline-none">
            {GENDERS.map((g) => <option key={g.value} value={g.value}>{g.label}</option>)}
          </select>
        </label>
        {field("Current location", "location")}
        {field("Current company", "current_company")}
        {field("Current designation", "current_designation")}
        {field("Total experience (years)", "total_experience", { type: "number" })}
        {field("Relevant experience (years)", "relevant_experience", { type: "number" })}
        {field("Notice period (days)", "notice_period", { type: "number" })}
        {field("Current salary", "current_salary", { type: "number", placeholder: "e.g. 1200000" })}
        {field("Expected salary", "expected_salary", { type: "number", placeholder: "e.g. 1500000" })}
        {field("LinkedIn URL", "linkedin_url")}
        {field("GitHub URL", "github_url")}
        {field("Portfolio URL", "portfolio_url")}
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
      </div>
    </Modal>
    <ConfirmDialog
      open={open && confirmOpen}
      title={editMode ? "Save these changes?" : "Create this candidate?"}
      description={
        <>
          <p>
            <strong>{`${form.first_name} ${form.last_name}`.trim() || "This candidate"}</strong>
            {form.email.trim() && <> · {form.email.trim()}</>}
          </p>
          <p className="mt-1">
            {editMode ? "The candidate's profile will be updated."
                      : "A new candidate record will be created. Choose Cancel to go back and keep editing."}
          </p>
        </>
      }
      confirmLabel={editMode ? "Yes, save" : "Yes, create"}
      cancelLabel="Cancel"
      onConfirm={() => void save()}
      onCancel={() => setConfirmOpen(false)}
    />
    </>
  );
}

// ------------------------------------------------------------- assign-to-job modal

function AssignToJobModal(props: {
  open: boolean; candidateIds: string[]; onClose: () => void; onDone: () => void; onError: (msg: string) => void;
}) {
  const { open, candidateIds, onClose, onDone, onError } = props;
  const [jobs, setJobs] = useState<TAJobLite[] | null>(null);
  const [jobId, setJobId] = useState("");
  const [busy, setBusy] = useState("");

  useEffect(() => {
    if (!open) { setJobs(null); setJobId(""); return; }
    let cancelled = false;
    // Developer 1's Job Management module serves GET /api/ta/jobs?status=open. Until it merges, this
    // returns 501 and the picker explains that instead of failing silently.
    taListOpenJobs().then((r) => !cancelled && setJobs(r.items ?? []))
      .catch(() => !cancelled && setJobs([]));
    return () => { cancelled = true; };
  }, [open]);

  const submit = async () => {
    if (!jobId) return;
    try {
      setBusy("Creating applications…");
      const res = await taBulkAssign(jobId, candidateIds);
      const created = res.results?.filter((r) => r.result === "created").length ?? candidateIds.length;
      onDone();
      void created;
    } catch (e) {
      onError((e as Error).message);
    } finally {
      setBusy("");
    }
  };

  return (
    <Modal open={open} onClose={onClose} locked={!!busy}
           title="Assign to job"
           description={`${candidateIds.length} candidate${candidateIds.length === 1 ? "" : "s"} selected. Pick the open job to create applications.`}
           footer={
             <>
               <button type="button" className="btn-ghost" onClick={onClose} disabled={!!busy}>Cancel</button>
               <button type="button" className="btn-primary" onClick={submit} disabled={!jobId || !!busy}>
                 <Briefcase className="size-4" aria-hidden /> {busy || "Assign and create applications"}
               </button>
             </>
           }>
      {jobs === null && <p className="text-sm text-slate-500">Loading open jobs…</p>}
      {jobs !== null && jobs.length === 0 && (
        <p className="rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-800">
          No jobs available yet. The Job Management module serves the open-jobs list (GET /api/ta/jobs?status=open);
          this picker fills in automatically once that module is merged.
        </p>
      )}
      <ul className="space-y-2">
        {(jobs ?? []).map((j) => (
          <li key={j.id}>
            <label className={cn("flex cursor-pointer items-center justify-between gap-3 rounded-xl border px-4 py-3 text-sm transition",
              jobId === j.id ? "border-violet-400 bg-violet-50" : "border-slate-200 bg-white hover:border-violet-300")}>
              <span className="flex items-center gap-2">
                <input type="radio" name="ta-job" checked={jobId === j.id} onChange={() => setJobId(j.id)}
                       aria-label={`Select job ${j.title}`} />
                <span>
                  <strong>{j.title}</strong>
                  <span className="block text-xs text-slate-500">
                    {j.department} · {j.experience} · {j.location}
                  </span>
                </span>
              </span>
              <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-xs font-medium text-emerald-700">{j.status}</span>
            </label>
          </li>
        ))}
      </ul>
    </Modal>
  );
}

// ------------------------------------------------------------- detail modal

function DetailModal(props: {
  open: boolean; candidate: TACandidate | null; onClose: () => void;
  onChanged: (c: TACandidate) => void; onError: (msg: string) => void; onAssign: (c: TACandidate) => void;
  onEdit: (c: TACandidate) => void;
}) {
  const { open, onClose, onChanged, onError, onAssign, onEdit } = props;
  const [tab, setTab] = useState<"overview" | "resume" | "notes" | "timeline" | "applications">("overview");
  const [note, setNote] = useState("");
  const [apps, setApps] = useState<{ items: Record<string, unknown>[]; message: string } | null>(null);
  const candidate = props.candidate;

  useEffect(() => { if (!open) { setTab("overview"); setNote(""); setApps(null); } }, [open]);
  useEffect(() => {
    if (!open || !candidate || apps) return;
    taCandidateApplications(candidate.id).then(setApps).catch(() => setApps({ items: [], message: "Unavailable." }));
  }, [open, candidate, apps]);

  if (!candidate) return null;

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

  const created = candidate.activity.find((a) => a.action === "created");
  const resumeEvents = candidate.documents.map((d) => ({ when: d.uploaded_at, label: `Resume received · ${d.name}` }));
  const timeline = [
    ...(created ? [{ when: created.created_at, label: "Candidate created", done: true }] : []),
    ...resumeEvents.map((e) => ({ when: e.when, label: e.label, done: true })),
    ...candidate.activity.filter((a) => a.action === "note_added" || a.action === "resume_replaced")
      .map((a) => ({ when: a.created_at, label: a.action.replace("_", " "), done: true })),
    { when: 0, label: "Assigned to job", done: false },
    { when: 0, label: "Interview rounds", done: false },
    { when: 0, label: "Offer", done: false },
    { when: 0, label: "Hired", done: false },
  ].sort((a, b) => (a.done === b.done ? (b.when || 0) - (a.when || 0) : a.done ? -1 : 1));

  return (
    <Modal open={open} onClose={onClose} size="xl"
           title={`${candidate.first_name} ${candidate.last_name}`}
           description={`${candidate.code} · created ${fmtDate(candidate.created_at)}`}>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2 text-sm">
        <span className="rounded-full bg-violet-100 px-2 py-0.5 text-xs font-medium capitalize text-violet-700">
          {candidate.source.replace("_", " ")}
        </span>
        <div className="flex gap-2">
          <button type="button" className="btn-ghost" onClick={() => onAssign(candidate)}>
            <Briefcase className="size-4" aria-hidden /> Assign to job
          </button>
          <button type="button" className="btn-ghost" onClick={() => onEdit(candidate)}>
            <PencilLine className="size-4" aria-hidden /> Edit
          </button>
        </div>
      </div>
      <div className="mb-4 flex gap-1 overflow-x-auto text-sm">
        {([["overview", "Overview"], ["resume", "Resume & documents"], ["notes", `Notes (${candidate.notes.length})`],
           ["timeline", "Track progress"], ["applications", "Applications"]] as const).map(([key, label]) => (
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
            ["Alternate phone", candidate.alternate_phone || "—"],
            ["Date of birth", candidate.date_of_birth || "—"], ["Gender", candidate.gender],
            ["Location", candidate.location || "—"],
            ["Current company", candidate.current_company || "—"],
            ["Designation", candidate.current_designation || "—"],
            ["Total experience", candidate.total_experience_years === null ? "—" : `${candidate.total_experience_years} yrs`],
            ["Relevant experience", candidate.relevant_experience_years === null ? "—" : `${candidate.relevant_experience_years} yrs`],
            ["Notice period", candidate.notice_period_days === null ? "—" : `${candidate.notice_period_days} days`],
            ["Current salary", candidate.current_salary === null ? "—" : String(candidate.current_salary)],
            ["Expected salary", candidate.expected_salary === null ? "—" : String(candidate.expected_salary)],
            ["LinkedIn", candidate.linkedin_url || "—"], ["GitHub", candidate.github_url || "—"],
            ["Portfolio", candidate.portfolio_url || "—"],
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
          {candidate.documents.length === 0 && <p className="text-sm text-slate-500">No documents uploaded yet.</p>}
          {candidate.documents.map((d) => (
            <div key={d.id} className="glass flex items-center justify-between rounded-xl px-4 py-3 text-sm">
              <span className="flex items-center gap-2">
                <FileText className="size-4 text-slate-400" aria-hidden />
                {d.name}
                <span className="text-xs text-slate-400">{fmtDate(d.uploaded_at)}</span>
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
        </div>
      )}

      {tab === "notes" && (
        <div className="space-y-4">
          <div className="flex gap-2">
            <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Add an internal HR note…"
                   aria-label="New note"
                   className="flex-1 rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm outline-none" />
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

      {tab === "timeline" && (
        <ol className="space-y-3">
          {timeline.map((t, i) => (
            <li key={i} className="flex items-start gap-3 text-sm">
              {t.done ? <CircleCheck className="mt-0.5 size-5 shrink-0 text-emerald-500" aria-hidden />
                      : <CircleDashed className="mt-0.5 size-5 shrink-0 text-slate-300" aria-hidden />}
              <span>
                {t.label}
                {t.done && <span className="block text-xs text-slate-400">{fmtDate(t.when)}</span>}
                {!t.done && <span className="block text-xs text-slate-400">Will appear once the Application module is connected</span>}
              </span>
            </li>
          ))}
        </ol>
      )}

      {tab === "applications" && (
        <div className="text-sm text-slate-600">
          <p>{apps?.message}</p>
          <p className="mt-2 text-xs text-slate-400">
            Applications and their per-job progress timelines are owned by the Application Management module.
          </p>
        </div>
      )}
    </Modal>
  );
}