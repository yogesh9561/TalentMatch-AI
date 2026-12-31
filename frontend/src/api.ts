import { expireSession, getAccessToken } from "./auth";
import type {
  GithubView, JdSource, Job, JobRole, LibraryCandidate, PolicyView, ResumeRef, RoleInput, RuleSet, ScreeningPolicy,
} from "./types";

export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
  ) {
    super(message);
  }
}

/**
 * fetch + Cognito bearer token. On a 401 it renews the token once and retries; if the session is
 * really gone it signs the user out (the app then shows the login page).
 */
async function authFetch(input: string, init: RequestInit = {}): Promise<Response> {
  const send = (token: string | null) => {
    const headers = new Headers(init.headers);
    if (token) headers.set("Authorization", `Bearer ${token}`);
    return fetch(input, { ...init, headers });
  };
  let token = await getAccessToken();
  let res = await send(token);
  if (res.status === 401 && token) {
    token = await getAccessToken(true);
    if (token) res = await send(token);
    if (!token || res.status === 401) expireSession();
  }
  return res;
}

async function errorMessage(res: Response): Promise<string> {
  let msg = res.statusText || "Request failed";
  try {
    const body = await res.json();
    if (typeof body.detail === "string") msg = body.detail;
    else if (Array.isArray(body.detail))
      msg = body.detail.map((d: { msg?: string; loc?: string[] }) => d.msg).join(", ");
  } catch {
    /* non-JSON error body */
  }
  return msg;
}

async function request<T>(input: string, init?: RequestInit & { json?: unknown }): Promise<T> {
  const { json, ...rest } = init ?? {};
  let res: Response;
  try {
    res = await authFetch(input, {
      ...rest,
      headers: json !== undefined ? { "Content-Type": "application/json", ...rest.headers } : rest.headers,
      body: json !== undefined ? JSON.stringify(json) : rest.body,
    });
  } catch {
    throw new ApiError("Can't reach the screening service. Check your connection and try again.", 0);
  }
  if (!res.ok) throw new ApiError(await errorMessage(res), res.status);
  if (res.status === 204) return undefined as T;
  return res.json() as Promise<T>;
}

/**
 * Downloads a file from a protected endpoint. Plain <a href> links can't send the bearer token, so we
 * fetch the file (following the redirect to S3 in AWS) and save the blob.
 */
export async function downloadFile(url: string, fallbackName: string): Promise<void> {
  const { blob, name } = await fetchBlob(url, fallbackName);
  const href = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = href;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(href), 10_000);
}

/**
 * Opens an HTML page from a protected endpoint in a new tab. The tab is opened synchronously (inside the
 * click) so popup blockers allow it, then pointed at the fetched page once it arrives.
 */
export async function openHtml(url: string): Promise<void> {
  const tab = window.open("", "_blank");
  if (tab) tab.document.title = "Preparing report…";
  try {
    const { blob } = await fetchBlob(url, "report.html");
    const href = URL.createObjectURL(new Blob([blob], { type: "text/html" }));
    if (tab) tab.location.href = href;
    else window.location.assign(href); // popups blocked: open in this tab
    window.setTimeout(() => URL.revokeObjectURL(href), 60_000);
  } catch (e) {
    tab?.close();
    throw e;
  }
}

async function fetchBlob(url: string, fallbackName: string): Promise<{ blob: Blob; name: string }> {
  let res: Response;
  try {
    res = await authFetch(url);
  } catch {
    throw new ApiError("Can't reach the screening service. Check your connection and try again.", 0);
  }
  if (!res.ok) throw new ApiError(await errorMessage(res), res.status);
  const blob = await res.blob();
  const disposition = res.headers.get("Content-Disposition") ?? "";
  const encoded = /filename\*=UTF-8''([^;]+)/i.exec(disposition)?.[1] ?? /filename="?([^";]+)"?/i.exec(disposition)?.[1];
  let name = fallbackName;
  if (encoded) {
    try {
      name = decodeURIComponent(encoded);
    } catch {
      name = encoded;
    }
  }
  return { blob, name };
}

// ------------------------------------------------------------------ job roles

export const listRoles = () => request<JobRole[]>("/api/roles");
export const createRole = (input: RoleInput) => request<JobRole>("/api/roles", { method: "POST", json: input });
export const updateRole = (id: string, input: RoleInput) =>
  request<JobRole>(`/api/roles/${encodeURIComponent(id)}`, { method: "PUT", json: input });
export const deleteRole = (id: string) =>
  request<void>(`/api/roles/${encodeURIComponent(id)}`, { method: "DELETE" });

// ------------------------------------------------------------------ uploads

interface UploadTicket {
  name: string;
  key: string;
  url: string;
  headers: Record<string, string>;
}

export interface UploadProgress {
  /** Files fully uploaded */
  done: number;
  total: number;
  /** 0..1 across all bytes */
  fraction: number;
}

/** PUT one file to a presigned URL with byte-level progress (fetch can't report upload progress). */
function putFile(t: UploadTicket, file: File, onBytes: (loaded: number) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", t.url);
    Object.entries(t.headers).forEach(([k, v]) => xhr.setRequestHeader(k, v));
    xhr.upload.onprogress = (e) => e.lengthComputable && onBytes(e.loaded);
    xhr.onload = () =>
      xhr.status >= 200 && xhr.status < 300
        ? (onBytes(file.size), resolve())
        : reject(new ApiError(`Upload of ${file.name} failed (${xhr.status})`, xhr.status));
    xhr.onerror = () => reject(new ApiError(`Upload of ${file.name} failed. Check your connection.`, 0));
    xhr.send(file);
  });
}

/**
 * Uploads files straight to storage (S3 in AWS) using short-lived URLs from the API.
 * Runs a few uploads in parallel and retries each file once.
 */
export async function uploadFiles(files: File[], onProgress?: (p: UploadProgress) => void): Promise<ResumeRef[]> {
  if (!files.length) return [];
  const tickets = await request<UploadTicket[]>("/api/uploads", {
    method: "POST",
    json: { files: files.map((f) => ({ name: f.name, size: f.size })) },
  });
  const totalBytes = files.reduce((s, f) => s + f.size, 0) || 1;
  const loaded = new Array<number>(files.length).fill(0);
  let done = 0;
  const report = () =>
    onProgress?.({ done, total: files.length, fraction: loaded.reduce((a, b) => a + b, 0) / totalBytes });
  report();

  let next = 0;
  const worker = async () => {
    while (next < files.length) {
      const i = next++;
      const onBytes = (b: number) => {
        loaded[i] = b;
        report();
      };
      try {
        await putFile(tickets[i], files[i], onBytes);
      } catch {
        await putFile(tickets[i], files[i], onBytes); // one retry
      }
      done++;
      report();
    }
  };
  await Promise.all(Array.from({ length: Math.min(6, files.length) }, worker));
  return tickets.map((t, i) => ({ key: t.key, filename: files[i].name }));
}

// ------------------------------------------------------------------ screenings

export const startScreening = (source: JdSource, resumes: ResumeRef[], ruleSetId?: string | null) =>
  request<Job>("/api/screen", { method: "POST", json: { ...source, resumes, ...(ruleSetId ? { rule_set_id: ruleSetId } : {}) } });

export const getJob = (id: string) => request<Job>(`/api/jobs/${encodeURIComponent(id)}`);

export type ReportFormat = "pdf" | "json" | "txt";

export function reportUrl(jobId: string, format: ReportFormat, candidateId?: string): string {
  const q = new URLSearchParams({ format });
  if (candidateId) q.set("candidate", candidateId);
  return `/api/jobs/${encodeURIComponent(jobId)}/report?${q}`;
}

// ------------------------------------------------------------------ candidate library
export const listCandidates = (params: { q?: string; role?: string; recommendation?: string }, signal?: AbortSignal) => {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v) qs.set(k, v);
  return request<LibraryCandidate[]>(`/api/candidates?${qs}`, { signal });
};
export const deleteCandidate = (jobId: string, candId: string) =>
  request<void>(`/api/candidates/${encodeURIComponent(jobId)}/${encodeURIComponent(candId)}`, { method: "DELETE" });
export const resumeUrl = (jobId: string, candId: string) =>
  `/api/candidates/${encodeURIComponent(jobId)}/${encodeURIComponent(candId)}/resume`;

// ------------------------------------------------------------------ GitHub analysis (optional)
const githubBase = (jobId: string, candId: string) =>
  `/api/candidates/${encodeURIComponent(jobId)}/${encodeURIComponent(candId)}/github`;
export const getGithub = (jobId: string, candId: string, signal?: AbortSignal) =>
  request<GithubView>(githubBase(jobId, candId), { signal });
export const analyzeGithub = (jobId: string, candId: string) =>
  request<GithubView>(`${githubBase(jobId, candId)}/analyze`, { method: "POST" });
export const briefingUrl = (jobId: string, candId: string, format: "pdf" | "html" = "pdf") =>
  `/api/candidates/${encodeURIComponent(jobId)}/${encodeURIComponent(candId)}/briefing?format=${format}`;
export const githubReportUrl = (jobId: string, candId: string, format: "pdf" | "json") =>
  `${githubBase(jobId, candId)}/report?format=${format}`;

export interface ChatTurn {
  role: "user" | "assistant";
  content: string;
}
/** Recruiter assistant: send the conversation so far, get the next answer (the server keeps no chat state). */
export const askAssistant = (messages: ChatTurn[]) =>
  request<{ reply: string }>("/api/chat", { method: "POST", json: { messages } });

export const getPolicy = () => request<PolicyView>("/api/policy");
export const savePolicy = (policy: ScreeningPolicy) => request<PolicyView>("/api/policy", { method: "PUT", json: policy });
// ------------------------------------------------------------------ saved rule sets

export const listRuleSets = () => request<RuleSet[]>("/api/rule-sets");
export const createRuleSet = (name: string, policy: ScreeningPolicy) =>
  request<RuleSet>("/api/rule-sets", { method: "POST", json: { name, policy } });
export const updateRuleSet = (id: string, name: string, policy: ScreeningPolicy) =>
  request<RuleSet>(`/api/rule-sets/${encodeURIComponent(id)}`, { method: "PUT", json: { name, policy } });
export const deleteRuleSet = (id: string) =>
  request<void>(`/api/rule-sets/${encodeURIComponent(id)}`, { method: "DELETE" });

/** Plain-English summary of unsaved settings. Saves nothing. */
export const previewPolicy = (policy: ScreeningPolicy, signal?: AbortSignal) =>
  request<PolicyView>("/api/policy/preview", { method: "POST", json: policy, signal });


// ------------------------------------------------------------------ TA Candidate module

import type {
  TAApplicationsView, TAAssignResult, TACandidate, TACandidateDraft, TACandidateInput, TACandidatePage,
  TACandidateStats, TADuplicateMatch, TAJobLite, TAParseCvReply,
} from "./types";

export interface TACandidateQuery {
  q?: string;
  skill?: string;
  source?: string;
  location?: string;
  stage?: string;
  starred_only?: boolean;
  min_exp?: number;
  max_exp?: number;
  sort?: string;
  page?: number;
  page_size?: number;
}

export const taListCandidates = (params: TACandidateQuery, signal?: AbortSignal) => {
  const qs = new URLSearchParams();
  Object.entries(params).forEach(([k, v]) => {
    if (v !== undefined && v !== null && v !== "" && v !== false) qs.set(k, String(v));
  });
  return request<TACandidatePage>(`/api/ta/candidates?${qs}`, { signal });
};

export const taCandidateStats = (signal?: AbortSignal) =>
  request<TACandidateStats>("/api/ta/candidates/summary", { signal });
export const taCheckDuplicate = (email: string, phone: string, name = "") => {
  const qs = new URLSearchParams({ email, phone, name });
  return request<TADuplicateMatch>(`/api/ta/candidates/check-duplicate?${qs}`);
};
export const taParseCv = (cvKey: string) =>
  request<TAParseCvReply>("/api/ta/candidates/parse-cv", { method: "POST", json: { cv_key: cvKey } });
export const taCreateCandidate = (input: TACandidateInput) =>
  request<TACandidate>("/api/ta/candidates", { method: "POST", json: input });
export const taGetCandidate = (id: string, signal?: AbortSignal) =>
  request<TACandidate>(`/api/ta/candidates/${encodeURIComponent(id)}`, { signal });
export const taUpdateCandidate = (id: string, input: TACandidateInput) =>
  request<TACandidate>(`/api/ta/candidates/${encodeURIComponent(id)}`, { method: "PUT", json: input });
export const taFavoriteIds = () => request<string[]>("/api/ta/candidates/favorites");

/** Job Management module (Developer 1): open jobs for the assign-to-job picker. */
export const taListOpenJobs = (signal?: AbortSignal) =>
  request<TAAssignJobList>("/api/ta/jobs", { signal });
export interface TAAssignJobList { items: TAJobLite[] }
/** Application Management module (Developer 3): create applications for many candidates at once. */
export const taBulkAssign = (jobId: string, candidateIds: string[]) =>
  request<{ results: TAAssignResult[] }>("/api/ta/applications/bulk",
    { method: "POST", json: { job_id: jobId, candidate_ids: candidateIds } });
export const taAddNote = (id: string, note: string) =>
  request<TACandidate>(`/api/ta/candidates/${encodeURIComponent(id)}/notes`,
    { method: "POST", json: { note } });
export interface TAAddDocumentInput {
  name: string;
  storage_key: string;
  file_type: string;
  file_size: number;
  kind: "resume" | "other";
}
export const taAddDocument = (id: string, doc: TAAddDocumentInput) =>
  request<TACandidate>(`/api/ta/candidates/${encodeURIComponent(id)}/documents`, { method: "POST", json: doc });
export const taDeleteCandidate = (id: string) =>
  request<void>(`/api/ta/candidates/${encodeURIComponent(id)}`, { method: "DELETE" });
export const taStarCandidate = (id: string, note = "") =>
  request<void>(`/api/ta/candidates/${encodeURIComponent(id)}/favorite`, { method: "POST", json: { note } });
export const taUnstarCandidate = (id: string) =>
  request<void>(`/api/ta/candidates/${encodeURIComponent(id)}/favorite`, { method: "DELETE" });
export const taCandidateApplications = (id: string, signal?: AbortSignal) =>
  request<TAApplicationsView>(`/api/ta/candidates/${encodeURIComponent(id)}/applications`, { signal });
export const taDocumentDownloadUrl = (id: string, docId: string) =>
  `/api/ta/candidates/${encodeURIComponent(id)}/documents/${encodeURIComponent(docId)}/download`;
export const taDocumentPreviewUrl = (id: string, docId: string) =>
  `/api/ta/candidates/${encodeURIComponent(id)}/documents/${encodeURIComponent(docId)}/preview`;

/** Uploads one CV and returns the parsed draft (plus the stored key to attach after saving). */
export async function taUploadAndParseCv(
  file: File,
  onProgress?: (label: string) => void,
): Promise<{ draft: TACandidateDraft; duplicate: TADuplicateMatch; doc: TAAddDocumentInput }> {
  onProgress?.("Uploading resume…");
  const [ref] = await uploadFiles([file]);
  onProgress?.("Reading the resume with AI…");
  const parsed = await taParseCv(ref.key);
  return {
    draft: parsed.draft,
    duplicate: parsed.duplicate,
    doc: { name: ref.filename, storage_key: ref.key, file_type: file.type, file_size: file.size, kind: "resume" },
  };
}

/** Fetches a stored document as a blob (auth headers included) so the UI can preview it inline. */
export async function fetchDocumentBlob(url: string): Promise<Blob> {
  const { blob } = await fetchBlob(url, "document");
  return blob;
}
