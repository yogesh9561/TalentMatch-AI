import { AnimatePresence, MotionConfig, motion } from "motion/react";
import { useCallback, useEffect, useState } from "react";
import { ApiError, createRole, getJob, listRoles, listRuleSets, startScreening, uploadFiles } from "./api";
import Background from "./components/Background";
import ChatAssistant from "./components/ChatAssistant";
import Header, { type View } from "./components/Header";
import CandidatesView from "./components/CandidatesView";
import ResultsView from "./components/ResultsView";
import SettingsView from "./components/SettingsView";
import RoleEditor from "./components/RoleEditor";
import RolesView from "./components/RolesView";
import TACandidatesView from "./components/TACandidatesView";
import { useToast } from "./components/Toast";
import UploadView, { type JdInput } from "./components/UploadView";
import { EASE } from "./lib/format";
import type { JdSource, Job, JobRole, RuleSet } from "./types";

const BASE_TITLE = "Cloudnaut TalentMatch AI";
const LAST_ROLE_KEY = "tm:lastRole";
const LAST_RULESET_KEY = "tm:lastRuleSet";

const params = () => new URLSearchParams(window.location.search);

function setUrl(update: Record<string, string | null>) {
  const url = new URL(window.location.href);
  for (const [k, v] of Object.entries(update)) {
    if (v) url.searchParams.set(k, v);
    else url.searchParams.delete(k);
  }
  window.history.replaceState(null, "", url);
}

interface EditorState {
  open: boolean;
  role: JobRole | null;
  /** Select the saved role in the screening form afterwards */
  selectAfterSave: boolean;
}

export default function App() {
  const notify = useToast();
  const [view, setView] = useState<View>(() => {
    const v = params().get("view");
    return v === "roles" || v === "ta" || v === "candidates" || v === "settings" ? v : "screen";
  });
  const [job, setJob] = useState<Job | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [restoring, setRestoring] = useState(() => params().get("job") !== null);
  const [roles, setRoles] = useState<JobRole[]>([]);
  const [rolesLoading, setRolesLoading] = useState(true);
  const [selectedRoleId, setSelectedRoleId] = useState<string | null>(() => localStorage.getItem(LAST_ROLE_KEY));
  const [editor, setEditor] = useState<EditorState>({ open: false, role: null, selectAfterSave: false });
  const [ruleSets, setRuleSets] = useState<RuleSet[]>([]);
  // null = the default AI rules
  const [selectedRuleSetId, setSelectedRuleSetId] = useState<string | null>(() => localStorage.getItem(LAST_RULESET_KEY));

  // ---------------------------------------------------------------- saved rule sets
  useEffect(() => {
    listRuleSets()
      .then((list) => {
        setRuleSets(list);
        setSelectedRuleSetId((cur) => (cur && list.some((r) => r.id === cur) ? cur : null));
      })
      .catch((e: Error) => notify({ kind: "error", title: "Couldn't load saved AI rules", body: e.message }));
  }, [notify]);

  const selectRuleSet = useCallback((id: string | null) => {
    setSelectedRuleSetId(id);
    if (id) localStorage.setItem(LAST_RULESET_KEY, id);
    else localStorage.removeItem(LAST_RULESET_KEY);
  }, []);

  const changeRuleSets = useCallback((next: RuleSet[]) => {
    setRuleSets(next);
    setSelectedRuleSetId((cur) => (cur && next.some((r) => r.id === cur) ? cur : null));
  }, []);

  // ---------------------------------------------------------------- roles
  const loadRoles = useCallback(async () => {
    try {
      const list = await listRoles();
      setRoles(list);
      setSelectedRoleId((cur) => (cur && list.some((r) => r.id === cur) ? cur : null));
    } catch (e) {
      notify({ kind: "error", title: "Couldn't load job roles", body: (e as Error).message });
    } finally {
      setRolesLoading(false);
    }
  }, [notify]);

  useEffect(() => {
    loadRoles();
  }, [loadRoles]);

  const selectRole = useCallback((id: string | null) => {
    setSelectedRoleId(id);
    if (id) localStorage.setItem(LAST_ROLE_KEY, id);
    else localStorage.removeItem(LAST_ROLE_KEY);
  }, []);

  const upsertRole = useCallback((role: JobRole) => {
    setRoles((rs) => [role, ...rs.filter((r) => r.id !== role.id)]);
  }, []);

  const onRoleSaved = (role: JobRole) => {
    upsertRole(role);
    if (editor.selectAfterSave || !editor.role) selectRole(role.id);
    setEditor((e) => ({ ...e, open: false }));
  };

  const navigate = useCallback((v: View) => {
    setView(v);
    setUrl({ view: v === "screen" ? null : v });
    window.scrollTo({ top: 0, behavior: "smooth" });
  }, []);

  // ---------------------------------------------------------------- screening restore + polling
  useEffect(() => {
    const id = params().get("job");
    if (!id) return;
    let cancelled = false;
    getJob(id)
      .then((j) => !cancelled && setJob(j))
      .catch(() => {
        if (cancelled) return;
        setUrl({ job: null, c: null });
        notify({ kind: "info", title: "That screening has expired", body: "Start a new one below." });
      })
      .finally(() => !cancelled && setRestoring(false));
    return () => {
      cancelled = true;
    };
  }, [notify]);

  useEffect(() => {
    if (!job || job.status !== "processing") return;
    let cancelled = false;
    let failures = 0;
    let timer: number;
    const tick = async () => {
      try {
        const next = await getJob(job.id);
        if (cancelled) return;
        failures = 0;
        setJob(next);
        if (next.status === "processing") timer = window.setTimeout(tick, 2000);
        else if (next.status === "done") {
          const failed = next.candidates.filter((c) => c.status === "error").length;
          notify({
            kind: failed ? "info" : "success",
            title: "Screening complete",
            body: `${next.total - failed} of ${next.total} candidates scored${failed ? `, ${failed} couldn't be read` : ""}.`,
          });
        }
      } catch (e) {
        if (cancelled) return;
        if (e instanceof ApiError && e.status === 404) {
          notify({ kind: "error", title: "Screening was lost", body: "The server restarted. Please run it again." });
          setJob(null);
          setUrl({ job: null, c: null });
          return;
        }
        failures++;
        timer = window.setTimeout(tick, Math.min(2000 * 2 ** failures, 15000));
      }
    };
    timer = window.setTimeout(tick, 1200);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [job?.id, job?.status, notify]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (job?.status === "processing") document.title = `(${job.completed}/${job.total}) Screening… · ${BASE_TITLE}`;
    else if (view === "roles") document.title = `Job roles · ${BASE_TITLE}`;
    else if (view === "ta") document.title = `TA Candidates · ${BASE_TITLE}`;
    else if (view === "candidates") document.title = `Candidates · ${BASE_TITLE}`;
    else if (view === "settings") document.title = `AI rules · ${BASE_TITLE}`;
    else if (job?.job_profile) document.title = `${job.job_profile.role_title} · ${BASE_TITLE}`;
    else document.title = BASE_TITLE;
  }, [job?.status, job?.completed, job?.total, job?.job_profile, view]);

  // ---------------------------------------------------------------- submit
  const submit = async (jd: JdInput, files: File[]) => {
    try {
      let source: JdSource;
      if (jd.kind === "role") {
        source = { role_id: jd.roleId };
      } else {
        let jdKey: string | undefined;
        if (jd.kind === "file") {
          setBusy("Uploading job description…");
          jdKey = (await uploadFiles([jd.file]))[0].key;
        }
        if (jd.saveAs) {
          setBusy("Saving job role…");
          const role = await createRole({
            title: jd.saveAs,
            department: "",
            ...(jdKey ? { jd_key: jdKey } : { jd_text: jd.kind === "paste" ? jd.text : "" }),
          });
          upsertRole(role);
          selectRole(role.id);
          notify({ kind: "success", title: "Role saved", body: `${role.title} is now in your job roles.` });
          source = { role_id: role.id };
        } else {
          source = jdKey ? { jd_key: jdKey } : { jd_text: jd.kind === "paste" ? jd.text : "" };
        }
      }

      setBusy(`Uploading 0 of ${files.length}…`);
      const refs = await uploadFiles(files, (p) =>
        setBusy(p.done < p.total ? `Uploading ${p.done} of ${p.total} · ${Math.round(p.fraction * 100)}%` : "Starting agents…"),
      );
      setBusy("Starting agents…");
      const created = await startScreening(source, refs, selectedRuleSetId);
      setJob(created);
      setUrl({ job: created.id, c: null, view: null });
      setView("screen");
      window.scrollTo({ top: 0, behavior: "smooth" });
    } catch (e) {
      notify({ kind: "error", title: "Couldn't start screening", body: (e as Error).message });
    } finally {
      setBusy(null);
    }
  };

  const reset = useCallback(() => {
    if (job?.status === "processing" && !window.confirm("Screening is still running. Leave and start a new one?")) return;
    setJob(null);
    setUrl({ job: null, c: null, view: null });
    setView("screen");
    window.scrollTo({ top: 0 });
  }, [job?.status]);

  const screenWithRole = (role: JobRole) => {
    if (job && job.status === "processing" && !window.confirm("A screening is still running. Start a new one?")) return;
    selectRole(role.id);
    setJob(null);
    setUrl({ job: null, c: null, view: null });
    setView("screen");
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  const screenKey = restoring ? "restoring" : job ? "results" : "upload";

  return (
    <MotionConfig reducedMotion="user">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-[70] focus:rounded-full focus:bg-ink focus:px-4 focus:py-2 focus:text-white"
      >
        Skip to content
      </a>
      <Background />
      <Header
        view={view}
        onNavigate={navigate}
        roleCount={roles.length}
        showNew={view === "screen" && job !== null}
        onNew={reset}
      />
      <main id="main">
        <AnimatePresence mode="wait">
          <motion.div
            key={view === "screen" ? screenKey : view}
            initial={{ opacity: 0, y: 16 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -12, filter: "blur(4px)" }}
            transition={{ duration: 0.4, ease: EASE }}
          >
            {view === "settings" ? (
              <SettingsView ruleSets={ruleSets} onRuleSetsChange={changeRuleSets} />
            ) : view === "ta" ? (
              <TACandidatesView />
            ) : view === "candidates" ? (
              <CandidatesView roles={roles} />
            ) : view === "roles" ? (
              <RolesView
                roles={roles}
                loading={rolesLoading}
                onCreate={() => setEditor({ open: true, role: null, selectAfterSave: false })}
                onEdit={(role) => setEditor({ open: true, role, selectAfterSave: false })}
                onScreen={screenWithRole}
                onDeleted={(id) => {
                  setRoles((rs) => rs.filter((r) => r.id !== id));
                  if (selectedRoleId === id) selectRole(null);
                }}
              />
            ) : restoring ? (
              <div className="mx-auto max-w-6xl space-y-3 px-4 pt-10 sm:px-6" aria-busy="true" aria-label="Loading screening">
                {[0, 1, 2, 3].map((i) => (
                  <div key={i} className="relative h-20 overflow-hidden rounded-2xl bg-white/60">
                    <span className="shimmer absolute inset-0" />
                  </div>
                ))}
              </div>
            ) : job ? (
              <ResultsView job={job} onRetry={reset} />
            ) : (
              <UploadView
                roles={roles}
                rolesLoading={rolesLoading}
                selectedRoleId={selectedRoleId}
                onSelectRole={selectRole}
                onCreateRole={() => setEditor({ open: true, role: null, selectAfterSave: true })}
                onEditRole={(role) => setEditor({ open: true, role, selectAfterSave: true })}
                onManageRoles={() => navigate("roles")}
                ruleSets={ruleSets}
                selectedRuleSetId={selectedRuleSetId}
                onSelectRuleSet={selectRuleSet}
                onManageRules={() => navigate("settings")}
                busy={busy}
                onSubmit={submit}
              />
            )}
          </motion.div>
        </AnimatePresence>
      </main>
      <footer className="pb-8 text-center text-xs text-slate-400">
        AI-assisted screening. Always review candidates before making hiring decisions.
      </footer>

      <ChatAssistant />
      <RoleEditor
        open={editor.open}
        role={editor.role}
        onClose={() => setEditor((e) => ({ ...e, open: false }))}
        onSaved={onRoleSaved}
      />
    </MotionConfig>
  );
}
