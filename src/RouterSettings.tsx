import { useEffect, useRef, useState, type FormEvent } from "react";

export default function RouterSettings({
  origin,
  revision,
  reconcile,
  expired,
}: {
  origin: string | null;
  revision: string;
  reconcile: () => void;
  expired: () => void;
}) {
  const [draft, setDraft] = useState<{
    origin: string;
    revision: string;
  } | null>(null);
  const [message, setMessage] = useState("");
  const [saving, setSaving] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!draft || active.current) return;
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
        expired();
        return;
      }
      if (response.status === 400) {
        setMessage(
          "Enter an exact local Router origin and a valid observer key.",
        );
        secret.focus();
        return;
      }
      if (response.status === 204)
        setMessage(
          "Observer settings saved in this Console. Select Refresh Router to verify the connection.",
        );
      else if (response.status === 409)
        setMessage(
          "Observer settings changed elsewhere. Review the current connection before editing again.",
        );
      else throw new Error("Unconfirmed save");
      update = true;
    } catch {
      if (!controller.signal.aborted) {
        setMessage(
          "Console could not confirm the save. Check the current connection before entering a key again.",
        );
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
        aria-disabled={saving}
        onClick={() => {
          if (saving) return;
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
