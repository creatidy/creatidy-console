import {
  useLayoutEffect,
  useRef,
  useState,
  type Dispatch,
  type FormEvent,
  type SetStateAction,
} from "react";

export type ObserverSaveState =
  "pending" | "saved" | "conflict" | "uncertain" | null;

export default function RouterSettings({
  origin,
  revision,
  reconcile,
  expired,
  reportSave,
  editBlocked,
}: {
  origin: string | null;
  revision: string;
  reconcile: () => void;
  expired: () => void;
  reportSave: Dispatch<SetStateAction<ObserverSaveState>>;
  editBlocked: boolean;
}) {
  const [draft, setDraft] = useState<{
    origin: string;
    revision: string;
  } | null>(null);
  const [message, setMessage] = useState("");
  const [saving, setSaving] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);
  const active = useRef<AbortController | null>(null);
  useLayoutEffect(
    () => () => {
      if (!active.current) return;
      active.current.abort();
      // Discard the editor and its request, not the fact that a write may exist.
      reportSave((state) => (state === "pending" ? "uncertain" : state));
    },
    [reportSave],
  );

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!draft || active.current || editBlocked) return;
    const form = event.currentTarget;
    const fields = new FormData(form);
    const body = JSON.stringify({
      origin: String(fields.get("origin") ?? "").trim(),
      credential: fields.get("credential"),
      revision: draft.revision,
    });
    const secret = form.elements.namedItem("credential") as HTMLInputElement;
    secret.value = "";
    const controller = new AbortController();
    active.current = controller;
    setSaving(true);
    setMessage("");
    reportSave("pending");
    let update = false;
    try {
      const response = await fetch("/api/router/settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        cache: "no-store",
        redirect: "error",
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]),
        body,
      });
      if (controller.signal.aborted) return;
      if (response.status === 401) {
        reportSave(null); // The write was rejected before replacement.
        expired();
        return;
      }
      if (response.status === 400) {
        reportSave(null);
        setMessage(
          "Enter an exact local Router origin and a valid observer key.",
        );
        secret.focus();
        return;
      }
      if (response.status === 204) reportSave("saved");
      else if (response.status === 409) reportSave("conflict");
      else throw new Error("Unconfirmed save");
      update = true;
    } catch {
      if (!controller.signal.aborted) {
        reportSave("uncertain");
        update = true;
      }
    } finally {
      active.current = null;
      if (!controller.signal.aborted) setSaving(false);
    }
    if (update) {
      setDraft(null);
      toggle.current?.focus();
      reconcile();
    }
  }

  return (
    <div>
      <button
        type="button"
        ref={toggle}
        aria-expanded={draft !== null}
        aria-disabled={saving || editBlocked}
        onClick={() => {
          if (saving || editBlocked) return;
          reportSave(null);
          setMessage("");
          setDraft(draft ? null : { origin: origin ?? "", revision });
        }}
      >
        {draft
          ? "Close observer settings"
          : origin
            ? "Edit observer settings"
            : "Set up Router observer"}
      </button>
      {draft && (
        <form
          aria-label="Router observer settings"
          onSubmit={(event) => void save(event)}
        >
          <p>
            Use a read-only observer key issued by Router on this trusted host.
            Do not enter an administrator, inference, or worker credential.
          </p>
          <label>
            Router origin
            <input
              name="origin"
              defaultValue={draft.origin}
              placeholder="http://127.0.0.1:8000"
              maxLength={128}
              required
              readOnly={saving}
            />
          </label>
          <label>
            Observer key
            <input
              name="credential"
              type="password"
              autoComplete="off"
              spellCheck={false}
              maxLength={4096}
              required
              readOnly={saving}
            />
          </label>
          <p>
            The key will be sent to this Console for storage and will not be
            shown again. Saving does not enable Router administration.
          </p>
          <button type="submit" aria-disabled={saving}>
            {saving ? "Saving observer settings" : "Save observer settings"}
          </button>
        </form>
      )}
      <p role="status">{message}</p>
    </div>
  );
}
