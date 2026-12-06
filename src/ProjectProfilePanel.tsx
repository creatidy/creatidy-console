import {
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type FormEvent,
} from "react";
import type { ProjectProfile } from "../server/project-profile";

const endpoint = "/api/project-profile";
const unconfirmedSave =
  "The save was not confirmed. Reopen the editor to check the saved profile before retrying.";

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
  const active = useRef<AbortController | null>(null);
  const saveInFlight = useRef(false);
  const needsReload = useRef(false);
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
    void (async () => {
      try {
        const response = await fetch(endpoint, options());
        if (!current()) return;
        if (response.status === 401) return onExpired();
        if (!response.ok) throw new Error();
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
      } catch {
        if (!current()) return;
        setNotice("");
        setError(
          "Project profile unavailable. Use a local Console and reopen the editor to try again.",
        );
      }
    })();
    const timer = window.setInterval(async () => {
      if (!current()) return;
      try {
        const response = await fetch("/api/kernel/session-check", options());
        if (!current()) return;
        if (response.status === 401) onExpired();
        else if (!response.ok) checkFailed();
      } catch {
        if (current()) checkFailed();
      }
    }, 5000);
    return () => {
      lifetime.abort();
      window.clearInterval(timer);
    };
  }, []);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const lifetime = active.current;
    if (
      !lifetime ||
      profile === undefined ||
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

  return (
    <>
      <p role="status">{notice}</p>
      {profile !== undefined && !saving && pendingRevision !== null && (
        <p role="status">
          The earlier save is still unconfirmed. The fields below are an
          editable draft, not a live view of the saved profile. Reopen the
          editor to read the saved profile again.
        </p>
      )}
      <p role="alert">{error}</p>
      {profile !== undefined && (
        <form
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
          <label htmlFor="project-model">Router model ID (manual choice)</label>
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
          <button type="submit" aria-disabled={saving || needsReload.current}>
            Save project profile
          </button>
          <p>
            Task-fit advice and executed model are unavailable in this editor.
            No Kilo handoff is configured.
          </p>
        </form>
      )}
    </>
  );
}
