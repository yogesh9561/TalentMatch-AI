import type { Candidate, Recommendation, ScoredCandidate } from "../types";

/** Pointer handler that feeds the `.spotlight` CSS effect. */
export function trackSpotlight(e: { currentTarget: HTMLElement; clientX: number; clientY: number }) {
  const r = e.currentTarget.getBoundingClientRect();
  e.currentTarget.style.setProperty("--mx", `${e.clientX - r.left}px`);
  e.currentTarget.style.setProperty("--my", `${e.clientY - r.top}px`);
}

export const cn = (...classes: (string | false | null | undefined)[]) => classes.filter(Boolean).join(" ");

/** Shared easing curve ("ease-out-quint"-like) for a consistent motion language. */
export const EASE = [0.22, 1, 0.36, 1] as const;

export const RECOMMENDATIONS: Recommendation[] = ["Strong Shortlist", "Shortlist", "Maybe", "Reject"];

export const REC_STYLE: Record<Recommendation, { badge: string; dot: string; bar: string }> = {
  "Strong Shortlist": { badge: "bg-emerald-50 text-emerald-700 ring-emerald-600/20", dot: "bg-emerald-500", bar: "bg-emerald-500" },
  Shortlist: { badge: "bg-indigo-50 text-indigo-700 ring-indigo-600/20", dot: "bg-indigo-500", bar: "bg-indigo-500" },
  Maybe: { badge: "bg-amber-50 text-amber-800 ring-amber-600/20", dot: "bg-amber-500", bar: "bg-amber-400" },
  Reject: { badge: "bg-rose-50 text-rose-700 ring-rose-600/20", dot: "bg-rose-500", bar: "bg-rose-400" },
};

export function scoreColor(score: number): string {
  if (score >= 80) return "#10b981";
  if (score >= 65) return "#6366f1";
  if (score >= 45) return "#f59e0b";
  return "#f43f5e";
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export const fileExt = (name: string) => (name.includes(".") ? name.split(".").pop()!.toLowerCase() : "");

export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return "?";
  return (parts[0][0] + (parts.length > 1 ? parts[parts.length - 1][0] : "")).toUpperCase();
}

const AVATAR_GRADIENTS = [
  "from-violet-500 to-indigo-500",
  "from-sky-500 to-cyan-500",
  "from-fuchsia-500 to-pink-500",
  "from-emerald-500 to-teal-500",
  "from-amber-500 to-orange-500",
  "from-rose-500 to-red-500",
];

export function avatarGradient(seed: string): string {
  let h = 0;
  for (const ch of seed) h = (h * 31 + ch.charCodeAt(0)) | 0;
  return AVATAR_GRADIENTS[Math.abs(h) % AVATAR_GRADIENTS.length];
}

export function displayName(c: Candidate): string {
  const n = c.resume?.candidate_name?.trim();
  return n && n.toLowerCase() !== "unknown" ? n : c.filename.replace(/\.[^.]+$/, "");
}

export const isScored = (c: Candidate): c is ScoredCandidate =>
  c.status === "done" && !!c.resume && !!c.match && !!c.narrative;

/** Seniority for display; hides the JD Agent's "Not specified" placeholder. */
export const seniority = (s: string | undefined | null) =>
  s && !/^not specified$/i.test(s.trim()) ? s : "";

export function timeAgo(unixSeconds: number): string {
  const s = Math.max(0, Date.now() / 1000 - unixSeconds);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  if (s < 86400 * 30) return `${Math.floor(s / 86400)} d ago`;
  return new Date(unixSeconds * 1000).toLocaleDateString();
}

export function formatDuration(ms: number): string {
  const s = Math.max(1, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.round(s / 60);
  return `${m} min`;
}
