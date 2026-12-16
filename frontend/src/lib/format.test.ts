import { afterEach, describe, expect, it, vi } from "vitest";
import type { Candidate } from "../types";
import {
  RECOMMENDATIONS, avatarGradient, cn, displayName, fileExt, formatBytes, formatDuration, initials, isScored, scoreColor,
  seniority, timeAgo,
} from "./format";

const cand = (over: Partial<Candidate> = {}): Candidate => ({
  id: "c1", filename: "Jane_Doe-CV.final.pdf", status: "done", stage: null, error: null, resume: null, match: null, narrative: null, ...over,
});

describe("cn", () => {
  it("joins truthy classes only", () => expect(cn("a", false, null, undefined, "", "b")).toBe("a b"));
});

describe("scoreColor uses the same bands as the backend", () => {
  it.each([[100, "#10b981"], [80, "#10b981"], [79, "#6366f1"], [65, "#6366f1"], [64, "#f59e0b"], [45, "#f59e0b"], [44, "#f43f5e"], [0, "#f43f5e"]])(
    "%i", (score, color) => expect(scoreColor(score)).toBe(color));
});

describe("formatBytes", () => {
  it.each([[0, "0 B"], [1023, "1023 B"], [1024, "1 KB"], [1536, "2 KB"], [1048576, "1.0 MB"], [10 * 1048576, "10.0 MB"]])(
    "%i", (n, out) => expect(formatBytes(n)).toBe(out));
});

describe("fileExt", () => {
  it.each([["cv.PDF", "pdf"], ["a.b.docx", "docx"], ["noext", ""], [".txt", "txt"]])("%s", (n, e) => expect(fileExt(n)).toBe(e));
});

describe("initials", () => {
  it.each([["Jane Doe", "JD"], ["  jane   mary  doe ", "JD"], ["Madonna", "M"], ["", "?"], ["   ", "?"], ["élodie dupont", "ÉD"]])(
    "%j", (n, i) => expect(initials(n)).toBe(i));
});

describe("avatarGradient", () => {
  it("is stable per name and always a known gradient", () => {
    expect(avatarGradient("Jane")).toBe(avatarGradient("Jane"));
    for (const n of ["", "a", "Jane Doe", "ünïcode", "x".repeat(500)]) expect(avatarGradient(n)).toMatch(/^from-\w+-\d+ to-\w+-\d+$/);
  });
});

describe("displayName", () => {
  it("prefers the extracted name", () => expect(displayName(cand({ resume: { candidate_name: " Jane Doe " } as never }))).toBe("Jane Doe"));
  it.each(["Unknown", "unknown", "  UNKNOWN ", ""])("falls back to the file name for %j", (name) =>
    expect(displayName(cand({ resume: { candidate_name: name } as never }))).toBe("Jane_Doe-CV.final"));
  it("works before the resume is read", () => expect(displayName(cand())).toBe("Jane_Doe-CV.final"));
});

describe("isScored", () => {
  const full = { resume: {}, match: {}, narrative: {} } as never;
  it("needs status done and all three agent results", () => {
    expect(isScored(cand({ ...(full as object) }))).toBe(true);
    expect(isScored(cand({ ...(full as object), status: "error" }))).toBe(false);
    expect(isScored(cand({ ...(full as object), narrative: null }))).toBe(false);
    expect(isScored(cand({ ...(full as object), match: null }))).toBe(false);
    expect(isScored(cand())).toBe(false);
  });
});

describe("seniority", () => {
  it.each([["Senior", "Senior"], ["Not specified", ""], ["  not specified ", ""], ["", ""], [undefined, ""], [null, ""]])(
    "%j", (s, out) => expect(seniority(s as never)).toBe(out));
});

describe("timeAgo", () => {
  afterEach(() => vi.useRealTimers());
  const at = (secondsAgo: number) => { vi.useFakeTimers(); vi.setSystemTime(1_800_000_000_000); return 1_800_000_000 - secondsAgo; };
  it.each([[5, "just now"], [59, "just now"], [60, "1 min ago"], [3599, "59 min ago"], [3600, "1 h ago"], [86399, "23 h ago"], [86400, "1 d ago"], [86400 * 29, "29 d ago"]])(
    "%is", (s, out) => expect(timeAgo(at(s))).toBe(out));
  it("shows a date after a month and never goes negative for future times", () => {
    expect(timeAgo(at(86400 * 40))).toMatch(/\d/);
    expect(timeAgo(at(-500))).toBe("just now");
  });
});

describe("formatDuration", () => {
  it.each([[0, "1s"], [400, "1s"], [1500, "2s"], [59_000, "59s"], [90_000, "2 min"], [600_000, "10 min"]])("%ims", (ms, out) =>
    expect(formatDuration(ms)).toBe(out));
});

describe("RECOMMENDATIONS", () => {
  it("lists the four outcomes in order", () => expect(RECOMMENDATIONS).toEqual(["Strong Shortlist", "Shortlist", "Maybe", "Reject"]));
});
