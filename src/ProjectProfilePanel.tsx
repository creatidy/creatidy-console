import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
} from "react";
import type { ProjectProfile } from "../server/project-profile";
import type { ProjectExecution } from "../server/project-execution";

const endpoint = "/api/project-profile";
const unconfirmedSave =
  "The save was not confirmed. Reopen the editor to check the saved profile before retrying.";
type SessionPhase = "checking" | "busy" | "verified";

export default function ProjectProfilePanel({
  expired,
  pendingRevision,
  setPendingRevision,
}: {
  expired: () => void;
  pendingRevision: string | null;
  setPendingRevision: (revision: string | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const [closureNotice, setClosureNotice] = useState("");
  const toggle = useRef<HTMLButtonElement>(null);
  const editor = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let restoreFocus = false;
    function onVisibilityChange() {
      if (document.visibilityState !== "visible") {
        restoreFocus ||=
          editor.current?.contains(document.activeElement) ?? false;
        setOpen(false);
      } else {
        if (restoreFocus && document.activeElement === document.body)
          toggle.current?.focus();
        restoreFocus = false;
      }
    }
    function onFocusIn() {
      restoreFocus = false;
    }
    document.addEventListener("visibilitychange", onVisibilityChange);
    document.addEventListener("focusin", onFocusIn);
    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
      document.removeEventListener("focusin", onFocusIn);
    };
  }, []);

  return (
    <section aria-labelledby="project-profile-heading">
      <h2 id="project-profile-heading" tabIndex={-1}>
        Development project
      </h2>
      <p>
        Save one local project and its intended Router model. Saving does not
        connect to a producer or start a run.
      </p>
      <button
        ref={toggle}
        type="button"
        aria-expanded={open}
        onClick={() => {
          setClosureNotice("");
          setOpen(!open);
        }}
      >
        {open ? "Close project profile" : "Open project profile"}
      </button>
      <p role="status">{closureNotice}</p>
      <p role="status">
        {!open && pendingRevision !== null ? unconfirmedSave : ""}
      </p>
      {open && (
        <div ref={editor}>
          <ProfileEditor
            expired={expired}
            pendingRevision={pendingRevision}
            setPendingRevision={setPendingRevision}
            close={(notice) => {
              if (editor.current?.contains(document.activeElement))
                toggle.current?.focus();
              setClosureNotice(notice);
              setOpen(false);
            }}
          />
        </div>
      )}
    </section>
  );
}

function ProfileEditor({
  expired,
  close,
  pendingRevision,
  setPendingRevision,
}: {
  expired: () => void;
  close: (notice: string) => void;
  pendingRevision: string | null;
  setPendingRevision: (revision: string | null) => void;
}) {
  const [profile, setProfile] = useState<ProjectProfile | null>();
  const [notice, setNotice] = useState("Loading project profile.");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [sessionPhase, setSessionPhase] = useState<SessionPhase>("checking");
  const active = useRef<AbortController | null>(null);
  const phase = useRef<SessionPhase>("checking");
  const saveInFlight = useRef(false);
  const needsReload = useRef(false);
  const status = useRef<HTMLParagraphElement>(null);
  const form = useRef<HTMLFormElement>(null);
  const execution = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef<HTMLElement | "execution" | null>(null);
  function pause() {
    phase.current = "busy";
    const focused = document.activeElement;
    if (focused && focused === execution.current) {
      restoreFocus.current = "execution";
      status.current?.focus();
    } else if (
      focused instanceof HTMLElement &&
      form.current?.contains(focused)
    ) {
      restoreFocus.current = focused;
      status.current?.focus();
    }
    setSessionPhase("busy");
  }
  const onBusy = useEffectEvent(pause);
  useLayoutEffect(() => {
    if (sessionPhase !== "verified") return;
    const target = restoreFocus.current;
    restoreFocus.current = null;
    if (document.activeElement === status.current && target)
      (target === "execution" ? execution.current : target)?.focus();
  }, [sessionPhase]);
  const onExpired = useEffectEvent(expired);
  const onCheckFailed = useEffectEvent(close);
  const onProfileRead = useEffectEvent((revision: string) => {
    // A changed revision fences the earlier write; it is not its receipt.
    if (pendingRevision !== revision) setPendingRevision(null);
  });

  useEffect(() => {
    const lifetime = new AbortController();
    active.current = lifetime;
    const options = () => ({
      cache: "no-store" as const,
      redirect: "error" as const,
      signal: AbortSignal.any([lifetime.signal, AbortSignal.timeout(5000)]),
    });
    const current = () =>
      !lifetime.signal.aborted && document.visibilityState === "visible";
    const checkFailed = () => {
      lifetime.abort();
      onCheckFailed(
        "Session check failed. Unsaved edits were discarded. Reopen the editor to try again.",
      );
    };
    let timer: ReturnType<typeof setTimeout>;
    let loaded = false;
    async function check() {
      if (!current()) return;
      try {
        // Do not race a proven non-commit with a session receipt that predates it.
        if (saveInFlight.current) return;
        if (phase.current !== "busy") {
          phase.current = "checking";
          if (loaded) setSessionPhase("checking");
        }
        const response = await fetch(
          loaded ? "/api/kernel/session-check" : endpoint,
          options(),
        );
        if (!current()) return;
        if (response.status === 401) return onExpired();
        if (response.status === 403 && (loaded || phase.current === "busy"))
          return checkFailed();
        if (
          response.status === 503 &&
          (await response.json().catch(() => null))?.code ===
            "session_check_busy"
        ) {
          if (!current()) return;
          onBusy();
          return;
        }
        if (!current()) return;
        if (!response.ok) throw new Error();
        if (loaded) {
          const result = await response.json();
          if (!current()) return;
          if (result?.authenticated !== true) return checkFailed();
        } else {
          const result = (await response.json()) as {
            profile: ProjectProfile | null;
          };
          if (!current()) return;
          onProfileRead(result.profile?.revision ?? "");
          setProfile(result.profile);
          setNotice(
            result.profile
              ? "Saved project profile loaded."
              : "No project profile saved.",
          );
          setError("");
          loaded = true;
        }
        phase.current = "verified";
        setSessionPhase("verified");
      } catch {
        if (!current()) return;
        if (phase.current === "busy") return;
        if (loaded) return checkFailed();
        setNotice("");
        setError(
          "Project profile unavailable. Use a local Console and reopen the editor to try again.",
        );
      } finally {
        if (current()) timer = setTimeout(() => void check(), 5000);
      }
    }
    void check();
    return () => {
      lifetime.abort();
      clearTimeout(timer);
    };
  }, []);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const lifetime = active.current;
    if (
      !lifetime ||
      profile === undefined ||
      phase.current !== "verified" ||
      saveInFlight.current ||
      needsReload.current ||
      document.visibilityState !== "visible"
    )
      return;
    const data = new FormData(event.currentTarget);
    const current = () =>
      !lifetime.signal.aborted && document.visibilityState === "visible";
    saveInFlight.current = true;
    setPendingRevision(profile?.revision ?? "");
    setSaving(true);
    setError("");
    setNotice("Saving project profile.");
    try {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        cache: "no-store",
        redirect: "error",
        signal: AbortSignal.any([lifetime.signal, AbortSignal.timeout(5000)]),
        body: JSON.stringify({
          revision: profile?.revision ?? "",
          repository: data.get("repository"),
          model: data.get("model"),
        }),
      });
      if (!current()) return;
      if (response.status === 401) {
        setPendingRevision(pendingRevision);
        return expired();
      }
      if (response.status === 400) {
        setPendingRevision(pendingRevision);
        setNotice("");
        setError(
          "Use a repository in owner/name form and an exact Router model ID, not URLs or credentials.",
        );
        return;
      }
      if (response.status === 409) {
        setPendingRevision(null);
        needsReload.current = true;
        setNotice("");
        setError(
          "The saved profile changed. Close and reopen the editor before saving again.",
        );
        return;
      }
      if (
        response.status === 503 &&
        (await response.json())?.code === "project_save_busy"
      ) {
        if (!current()) return;
        pause();
        setPendingRevision(pendingRevision);
        setNotice("The profile was not saved. You can retry the save.");
        return;
      }
      if (!response.ok) throw new Error();
      const result = (await response.json()) as { profile: ProjectProfile };
      if (!current()) return;
      setPendingRevision(null);
      setProfile(result.profile);
      setNotice("Project profile saved.");
    } catch {
      if (!current()) return;
      needsReload.current = true;
      setNotice("");
      setError(
        "Save could not be confirmed. Close and reopen the editor to check the saved profile.",
      );
    } finally {
      saveInFlight.current = false;
      if (current()) setSaving(false);
    }
  }

  const sessionBusy = sessionPhase === "busy";
  return (
    <>
      <p
        ref={status}
        role="status"
        tabIndex={-1}
        onBlur={() => {
          restoreFocus.current = null;
        }}
      >
        {sessionBusy
          ? "Console is busy checking your session. Any unsaved edits are kept until the session is verified."
          : sessionPhase === "checking" && profile !== undefined
            ? "Verifying your session."
            : notice}
      </p>
      {!sessionBusy &&
        profile !== undefined &&
        !saving &&
        pendingRevision !== null && (
          <p role="status">
            The earlier save is still unconfirmed. The fields below are an
            editable draft, not a live view of the saved profile. Reopen the
            editor to read the saved profile again.
          </p>
        )}
      {!sessionBusy && <p role="alert">{error}</p>}
      {profile !== undefined && (
        <div hidden={sessionBusy} inert={sessionBusy}>
          <form
            ref={form}
            onSubmit={(event) => void save(event)}
            aria-label="Project profile"
          >
            <label htmlFor="project-repository">Forgejo repository</label>
            <input
              id="project-repository"
              name="repository"
              defaultValue={profile?.repository}
              required
              maxLength={200}
              autoComplete="off"
              spellCheck={false}
              aria-describedby="project-repository-help"
              readOnly={saving}
            />
            <p id="project-repository-help">
              Use owner/name on forgejo.creatidy.com. Console does not check
              repository access in this editor.
            </p>
            <label htmlFor="project-model">
              Router model ID (manual choice)
            </label>
            <input
              id="project-model"
              name="model"
              defaultValue={profile?.model}
              required
              maxLength={512}
              autoComplete="off"
              spellCheck={false}
              aria-describedby="project-model-help"
              readOnly={saving}
            />
            <p id="project-model-help">
              Use the exact ID from Router. Availability and policy are not
              checked here. Do not enter credentials.
            </p>
            <button
              type="submit"
              aria-disabled={
                saving || needsReload.current || sessionPhase !== "verified"
              }
            >
              Save project profile
            </button>
            <p>Task-fit advice is not available in this editor.</p>
          </form>
        </div>
      )}
      {profile && !sessionBusy && (
        <ProjectExecutionCheck
          key={profile.revision}
          expired={expired}
          canRead={() => phase.current === "verified"}
          verified={sessionPhase === "verified"}
          buttonRef={execution}
        />
      )}
    </>
  );
}

const executionNotices = {
  no_profile: "Save a project profile before launching Kilo.",
  no_credentials:
    "Configure the dedicated inference and execution observer keys for the current Router, then launch Kilo again.",
  no_launch:
    "No Kilo launch with captured Router responses matches the current profile and keys.",
  changed:
    "The project launch or connection changed during the check. Check again.",
  unverified:
    "Router did not confirm this request. It may be incomplete, expired, or outside this observer's scope.",
  denied:
    "Router denied the execution observation. Check the dedicated observer key.",
  unavailable:
    "Execution observation unavailable. Check the Router connection and version.",
};

function ProjectExecutionCheck({
  expired,
  canRead,
  verified,
  buttonRef,
}: {
  expired: () => void;
  canRead: () => boolean;
  verified: boolean;
  buttonRef: React.Ref<HTMLButtonElement>;
}) {
  const active = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{
    evidence: Extract<ProjectExecution, { status: "checked" }>;
    checkedAt: string;
  } | null>(null);
  const [notice, setNotice] = useState("");
  useEffect(() => () => active.current?.abort(), []);

  async function check() {
    if (!canRead() || active.current || document.visibilityState !== "visible")
      return;
    const request = new AbortController();
    active.current = request;
    const visible = () =>
      !request.signal.aborted && document.visibilityState === "visible";
    setBusy(true);
    setResult(null);
    setNotice(
      "Checking the latest Kilo launch with captured Router responses.",
    );
    try {
      const response = await fetch("/api/project-execution", {
        method: "POST",
        cache: "no-store",
        redirect: "error",
        signal: AbortSignal.any([request.signal, AbortSignal.timeout(5000)]),
      });
      if (!visible()) return;
      if (response.status === 401) return expired();
      if (!response.ok) throw new Error();
      const evidence = (await response.json()) as ProjectExecution;
      if (!visible()) return;
      if (evidence.status === "checked")
        setResult({ evidence, checkedAt: new Date().toISOString() });
      setNotice(
        evidence.status !== "checked"
          ? executionNotices[evidence.status]
          : evidence.requests.length
            ? "Router execution check finished."
            : "No completed Kilo request captured yet.",
      );
    } catch {
      if (visible()) setNotice(executionNotices.unavailable);
    } finally {
      active.current = null;
      if (!request.signal.aborted) setBusy(false);
    }
  }

  return (
    <section aria-labelledby="project-execution-heading">
      <h3 id="project-execution-heading">Kilo launch and Router execution</h3>
      <p>
        From the Console source directory on Linux or WSL2, launch Kilo in the
        local checkout for this saved repository:
      </p>
      <p>
        <code>npm run kilo:project -- launch /path/to/checkout</code>
      </p>
      <button
        ref={buttonRef}
        type="button"
        aria-disabled={busy || !verified}
        onClick={() => void check()}
      >
        Check latest launch
      </button>
      <div hidden={!verified} inert={!verified}>
        <p role="status" aria-label="Kilo execution check">
          {notice}
        </p>
        {result && (
          <div aria-label="Historical Kilo execution snapshot" role="group">
            <p>
              Historical snapshot checked at{" "}
              <time dateTime={result.checkedAt}>
                {result.checkedAt.slice(0, 19).replace("T", " ")} UTC
              </time>
              . Later launches or connection changes are not reflected until you
              check again.
            </p>
            <p>
              Selected for launch:{" "}
              <strong>{result.evidence.selected.model}</strong> (
              {result.evidence.selected.repository}).
            </p>
            {result.evidence.requests.length > 0 && (
              <ol aria-label="Router requests captured by this check">
                {result.evidence.requests.map((request, index) => (
                  <li key={index}>
                    {request.kind === "tool_continuation"
                      ? "Tool continuation: "
                      : "Interactive request: "}
                    {request.status === "confirmed" ? (
                      <>
                        Executed Router target:{" "}
                        <strong>{request.target.model}</strong> (
                        {request.target.provider}, {request.target.resource_id},{" "}
                        {request.target.variant}).
                      </>
                    ) : (
                      executionNotices[request.status]
                    )}
                  </li>
                ))}
              </ol>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
