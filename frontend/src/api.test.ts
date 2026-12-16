import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const authMock = vi.hoisted(() => ({ getAccessToken: vi.fn(), expireSession: vi.fn() }));
vi.mock("./auth", () => authMock);

import { ApiError, downloadFile, getJob, listRoles, createRole, deleteRole, reportUrl, startScreening, uploadFiles } from "./api";

const reply = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(body === undefined ? null : typeof body === "string" ? body : JSON.stringify(body), {
    status, headers: { "Content-Type": "application/json", ...headers },
  });

let fetchMock: ReturnType<typeof vi.fn>;
const headerOf = (call: number, name: string) => new Headers(fetchMock.mock.calls[call][1].headers).get(name);

beforeEach(() => {
  authMock.getAccessToken.mockReset().mockResolvedValue("tok-1");
  authMock.expireSession.mockReset();
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe("authorisation", () => {
  it("sends the bearer token", async () => {
    fetchMock.mockResolvedValue(reply([]));
    await listRoles();
    expect(headerOf(0, "Authorization")).toBe("Bearer tok-1");
  });

  it("sends no Authorization header when sign-in is off", async () => {
    authMock.getAccessToken.mockResolvedValue(null);
    fetchMock.mockResolvedValue(reply([]));
    await listRoles();
    expect(headerOf(0, "Authorization")).toBeNull();
  });

  it("renews the token once on a 401 and retries with the new one", async () => {
    authMock.getAccessToken.mockResolvedValueOnce("old").mockResolvedValueOnce("new");
    fetchMock.mockResolvedValueOnce(reply({ detail: "expired" }, 401)).mockResolvedValueOnce(reply([{ id: "r1" }]));
    expect(await listRoles()).toEqual([{ id: "r1" }]);
    expect(authMock.getAccessToken).toHaveBeenNthCalledWith(2, true);
    expect(headerOf(0, "Authorization")).toBe("Bearer old");
    expect(headerOf(1, "Authorization")).toBe("Bearer new");
    expect(authMock.expireSession).not.toHaveBeenCalled();
  });

  it("ends the session if the retry is rejected too", async () => {
    fetchMock.mockResolvedValue(reply({ detail: "Invalid sign-in token." }, 401));
    await expect(listRoles()).rejects.toMatchObject({ status: 401, message: "Invalid sign-in token." });
    expect(authMock.expireSession).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(2); // one retry, never a loop
  });

  it("ends the session if the token can't be renewed", async () => {
    authMock.getAccessToken.mockResolvedValueOnce("old").mockResolvedValueOnce(null);
    fetchMock.mockResolvedValue(reply({ detail: "expired" }, 401));
    await expect(listRoles()).rejects.toBeInstanceOf(ApiError);
    expect(authMock.expireSession).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("does not end a session on 401 when there was never a token", async () => {
    authMock.getAccessToken.mockResolvedValue(null);
    fetchMock.mockResolvedValue(reply({ detail: "Sign in required." }, 401));
    await expect(listRoles()).rejects.toThrow("Sign in required.");
    expect(authMock.expireSession).not.toHaveBeenCalled();
  });

  it.each([403, 404, 409, 422, 500])("does not treat %i as an auth problem", async (status) => {
    fetchMock.mockResolvedValue(reply({ detail: "nope" }, status));
    await expect(listRoles()).rejects.toMatchObject({ status });
    expect(authMock.expireSession).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("requests and errors", () => {
  it("posts JSON with a content type", async () => {
    fetchMock.mockResolvedValue(reply({ id: "r1" }, 201));
    await createRole({ title: "Backend", department: "", jd_text: "x" });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("/api/roles");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body)).toEqual({ title: "Backend", department: "", jd_text: "x" });
    expect(headerOf(0, "Content-Type")).toBe("application/json");
  });

  it("returns undefined for 204", async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 204 }));
    expect(await deleteRole("r1")).toBeUndefined();
  });

  it("url-encodes ids", async () => {
    fetchMock.mockResolvedValue(reply({}));
    await getJob("a/b c");
    expect(fetchMock.mock.calls[0][0]).toBe("/api/jobs/a%2Fb%20c");
  });

  it("reads a string detail", async () => {
    fetchMock.mockResolvedValue(reply({ detail: "Job role not found" }, 404));
    await expect(getJob("x")).rejects.toThrow("Job role not found");
  });

  it("joins validation messages", async () => {
    fetchMock.mockResolvedValue(reply({ detail: [{ msg: "too short" }, { msg: "required" }] }, 422));
    await expect(getJob("x")).rejects.toThrow("too short, required");
  });

  it("falls back to the status text for non-JSON errors", async () => {
    fetchMock.mockResolvedValue(new Response("<html>", { status: 502, statusText: "Bad Gateway" }));
    await expect(getJob("x")).rejects.toThrow("Bad Gateway");
  });

  it("reports an unreachable service with status 0", async () => {
    fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));
    await expect(getJob("x")).rejects.toMatchObject({ status: 0, message: expect.stringMatching(/Can't reach/) });
  });

  it("builds report links", () => {
    expect(reportUrl("j1", "pdf")).toBe("/api/jobs/j1/report?format=pdf");
    expect(reportUrl("j1", "json", "c 1")).toBe("/api/jobs/j1/report?format=json&candidate=c+1");
  });

  it("sends the chosen rule set only when there is one", async () => {
    fetchMock.mockImplementation(async () => reply({ id: "j1" }, 201));
    await startScreening({ role_id: "r1" }, [{ key: "uploads/a", filename: "a.pdf" }], "rs1");
    await startScreening({ role_id: "r1" }, [{ key: "uploads/a", filename: "a.pdf" }], null);
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).rule_set_id).toBe("rs1");
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).not.toHaveProperty("rule_set_id");
  });

  it("starts a screening with the chosen source", async () => {
    fetchMock.mockResolvedValue(reply({ id: "j1" }, 201));
    await startScreening({ role_id: "r1" }, [{ key: "uploads/a", filename: "a.pdf" }]);
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ role_id: "r1", resumes: [{ key: "uploads/a", filename: "a.pdf" }] });
  });
});

describe("downloadFile", () => {
  let click: ReturnType<typeof vi.fn>;
  let created: HTMLAnchorElement[];

  beforeEach(() => {
    created = [];
    click = vi.fn();
    URL.createObjectURL = vi.fn(() => "blob:fake");
    URL.revokeObjectURL = vi.fn();
    const make = document.createElement.bind(document);
    vi.spyOn(document, "createElement").mockImplementation((tag: string) => {
      const el = make(tag);
      if (tag === "a") {
        (el as HTMLAnchorElement).click = click as unknown as () => void;
        created.push(el as HTMLAnchorElement);
      }
      return el;
    });
  });

  it("downloads with the token and saves under the server's file name", async () => {
    fetchMock.mockResolvedValue(new Response("pdf-bytes", { headers: { "Content-Disposition": 'attachment; filename="screening-report.pdf"' } }));
    await downloadFile("/api/jobs/j1/report?format=pdf", "fallback.pdf");
    expect(headerOf(0, "Authorization")).toBe("Bearer tok-1");
    expect(created[0].download).toBe("screening-report.pdf");
    expect(created[0].href).toBe("blob:fake");
    expect(click).toHaveBeenCalledTimes(1);
    expect(document.querySelector("a[download]")).toBeNull(); // temporary link is removed
  });

  it("decodes percent-encoded names (resumes with accents or spaces)", async () => {
    fetchMock.mockResolvedValue(new Response("x", { headers: { "Content-Disposition": 'attachment; filename="r%C3%A9sum%C3%A9%20Jane.pdf"' } }));
    await downloadFile("/api/candidates/j/c/resume", "fallback.pdf");
    expect(created[0].download).toBe("résumé Jane.pdf");
  });

  it("uses the fallback name when the header isn't readable (cross-origin redirect to S3)", async () => {
    fetchMock.mockResolvedValue(new Response("x"));
    await downloadFile("/api/candidates/j/c/resume", "Jane CV.pdf");
    expect(created[0].download).toBe("Jane CV.pdf");
  });

  it("doesn't crash on a malformed encoded name", async () => {
    fetchMock.mockResolvedValue(new Response("x", { headers: { "Content-Disposition": 'attachment; filename="bad%E0%A4%A.pdf"' } }));
    await downloadFile("/x", "fallback.pdf");
    expect(created[0].download).toContain("bad");
  });

  it("surfaces server errors instead of saving an error page", async () => {
    fetchMock.mockResolvedValue(reply({ detail: "No completed candidates to report on" }, 404));
    await expect(downloadFile("/api/jobs/j1/report", "r.pdf")).rejects.toThrow("No completed candidates to report on");
    expect(click).not.toHaveBeenCalled();
  });

  it("reports a network failure", async () => {
    fetchMock.mockRejectedValue(new TypeError("offline"));
    await expect(downloadFile("/x", "r.pdf")).rejects.toMatchObject({ status: 0 });
  });
});

describe("uploadFiles", () => {
  class FakeXhr {
    static instances: FakeXhr[] = [];
    static behaviour: (x: FakeXhr) => void = (x) => { x.status = 200; x.onload?.(); };
    status = 0;
    headers: Record<string, string> = {};
    upload: { onprogress: ((e: unknown) => void) | null } = { onprogress: null };
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    url = "";
    method = "";
    constructor() { FakeXhr.instances.push(this); }
    open(m: string, u: string) { this.method = m; this.url = u; }
    setRequestHeader(k: string, v: string) { this.headers[k] = v; }
    send() { queueMicrotask(() => FakeXhr.behaviour(this)); }
  }

  beforeEach(() => {
    FakeXhr.instances = [];
    FakeXhr.behaviour = (x) => { x.status = 200; x.onload?.(); };
    vi.stubGlobal("XMLHttpRequest", FakeXhr);
  });

  const file = (name: string, size = 10) => new File(["x".repeat(size)], name);
  const tickets = (names: string[]) => names.map((n, i) => ({ name: n, key: `uploads/${i}-${n}`, url: `https://s3/${i}`, headers: { "Content-Type": "text/plain" } }));

  it("asks for upload links with the token, then PUTs each file without it", async () => {
    fetchMock.mockResolvedValue(reply(tickets(["a.txt", "b.txt"])));
    const refs = await uploadFiles([file("a.txt"), file("b.txt")]);
    expect(refs).toEqual([{ key: "uploads/0-a.txt", filename: "a.txt" }, { key: "uploads/1-b.txt", filename: "b.txt" }]);
    expect(headerOf(0, "Authorization")).toBe("Bearer tok-1");
    expect(FakeXhr.instances).toHaveLength(2);
    expect(FakeXhr.instances.every((x) => x.method === "PUT" && !("Authorization" in x.headers))).toBe(true); // presigned URL is the credential
  });

  it("retries a failed upload once", async () => {
    fetchMock.mockResolvedValue(reply(tickets(["a.txt"])));
    let n = 0;
    FakeXhr.behaviour = (x) => { n++; x.status = n === 1 ? 500 : 200; x.onload?.(); };
    await expect(uploadFiles([file("a.txt")])).resolves.toHaveLength(1);
    expect(FakeXhr.instances).toHaveLength(2);
  });

  it("gives up after the retry fails", async () => {
    fetchMock.mockResolvedValue(reply(tickets(["a.txt"])));
    FakeXhr.behaviour = (x) => { x.status = 403; x.onload?.(); };
    await expect(uploadFiles([file("a.txt")])).rejects.toThrow(/Upload of a.txt failed \(403\)/);
  });

  it("reports a dropped connection", async () => {
    fetchMock.mockResolvedValue(reply(tickets(["a.txt"])));
    FakeXhr.behaviour = (x) => x.onerror?.();
    await expect(uploadFiles([file("a.txt")])).rejects.toThrow(/Check your connection/);
  });

  it("reports progress and finishes at 100%", async () => {
    fetchMock.mockResolvedValue(reply(tickets(["a.txt", "b.txt"])));
    const seen: number[] = [];
    await uploadFiles([file("a.txt"), file("b.txt")], (p) => seen.push(p.done));
    expect(seen[0]).toBe(0);
    expect(seen.at(-1)).toBe(2);
  });

  it("does nothing for an empty list", async () => {
    expect(await uploadFiles([])).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("shows the server's reason when links are refused", async () => {
    fetchMock.mockResolvedValue(reply({ detail: "a.exe: only PDF, DOCX or TXT files are supported" }, 400));
    await expect(uploadFiles([file("a.exe")])).rejects.toThrow(/only PDF, DOCX or TXT/);
  });
});
