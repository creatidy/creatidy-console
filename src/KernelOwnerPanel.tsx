import { useEffect, useRef, useState } from "react";
import {
  FORGEJO_ORIGIN,
  MAX_FORGEJO_SUBJECTS,
  forgejoSubjectRoutes,
} from "../server/forgejo-navigation.ts";
import { useNavigationFocus } from "./useNavigationFocus.ts";

type Proposal = {
  scope: string;
  digest: string;
  text: string;
  forgejoSubjects: unknown[];
};

const readingDisposition =
  "Reading the disposition of the exact original approval.";
const checkingReceipt =
  "Checking the exact original command on its original channel.";
const unknownCheckOutcome =
  "The outcome remains unknown; do not issue a new command blindly.";
const emptyHistoryMessage = "No command entries are retained in this history.";
const scopeInterrupted =
  "Approval scope read interrupted. Inspect it again when the proposal is available.";
const scopeReceived =
  "Approval scope received. It may have changed; this is not an approval.";
const submittingApproval =
  "Submitting approval; a lost reply cannot prove its outcome.";
const interruptedApproval =
  "Approval outcome may be unknown; do not retry blindly. Check command history and producer evidence.";
const expiryFormat = "Use 1 to 19 digits, starting with 1 to 9.";

function expiryProblem(value: string): string {
  if (!/^[1-9][0-9]{0,18}$/.test(value)) return expiryFormat;
  if (BigInt(value) > 9223372036854775807n)
    return "Enter a value no greater than 9223372036854775807.";
  return "";
}
const staleApprovalRefusal =
  "Kernel refused the previously checked approval before execution because its revision was stale. Do not retry that approval. A new approval requires a fresh review. Inspect command history for the matching entry.";

function isCheckingOutcome(message: string) {
  return message === readingDisposition || message === checkingReceipt;
}

export default function KernelOwnerPanel({ expired }: { expired: () => void }) {
  const [status, setStatus] = useState<
    | "checking"
    | "unavailable"
    | "disconnected"
    | "connected"
    | "unsupported"
    | "invalid"
    | "busy"
  >("checking");
  const [proposal, setProposal] = useState<Proposal>();
  const [visible, setVisible] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const disclosure = useRef<HTMLDetailsElement>(null);
  const disclosureOpen = useRef(false);
  const navigation = useNavigationFocus(
    !retrying && (status === "connected" ? visible : status !== "checking"),
  );
  const [canApprove, setCanApprove] = useState(false);
  const [approvalScope, setApprovalScope] = useState<{
    digest: string;
    text: string;
  }>();
  const [scopeStatus, setScopeStatus] = useState("");
  const scopeGeneration = useRef(0);
  const scopeRequest = useRef<AbortController | undefined>(undefined);
  const retryProposal = useRef<(() => void) | undefined>(undefined);
  const retryButton = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const hide = () => {
      scopeGeneration.current++;
      const wasReading = scopeRequest.current !== undefined;
      scopeRequest.current?.abort();
      scopeRequest.current = undefined;
      setApprovalScope(undefined);
      setScopeStatus((current) =>
        wasReading || current === scopeInterrupted ? scopeInterrupted : "",
      );
    };
    const visibility = () => {
      if (document.visibilityState !== "visible") hide();
    };
    document.addEventListener("visibilitychange", visibility);
    return () => {
      document.removeEventListener("visibilitychange", visibility);
      hide();
    };
  }, []);

  useEffect(() => {
    if (!visible || status !== "connected") {
      scopeGeneration.current++;
      if (scopeRequest.current) {
        scopeRequest.current.abort();
        scopeRequest.current = undefined;
        setScopeStatus(scopeInterrupted);
      } else
        setScopeStatus((current) => (current === scopeReceived ? "" : current));
    }
    if (status !== "connected") {
      setApprovalScope(undefined);
      setScopeStatus((current) =>
        current === scopeInterrupted ? current : "",
      );
    }
  }, [visible, status]);

  async function readApprovalScope() {
    const current = ++scopeGeneration.current;
    scopeRequest.current?.abort();
    const controller = new AbortController();
    scopeRequest.current = controller;
    const timer = setTimeout(() => controller.abort(), 5000);
    setApprovalScope(undefined);
    setScopeStatus("Reading approval scope.");
    try {
      const response = await fetch("/api/kernel/approval-scope", {
        cache: "no-store",
        signal: controller.signal,
      });
      if (response.status === 401) {
        if (current === scopeGeneration.current) expired();
        return;
      }
      if (!response.ok) throw new Error();
      const result = (await response.json()) as {
        status?: unknown;
        scope?: unknown;
        digest?: unknown;
        proposalDigest?: unknown;
        text?: unknown;
      };
      if (result.status === "unsupported" || result.status === "invalid") {
        if (current === scopeGeneration.current)
          setScopeStatus(
            result.status === "unsupported"
              ? "Console does not support this approval scope format."
              : "Kernel returned an invalid approval scope.",
          );
        return;
      }
      if (
        result.status !== "connected" ||
        result.scope !== proposal?.scope ||
        !proposal ||
        result.proposalDigest !== proposal.digest ||
        typeof result.digest !== "string" ||
        !/^[0-9a-f]{64}$/.test(result.digest) ||
        typeof result.text !== "string"
      )
        throw new Error();
      const session = await fetch("/api/kernel/session-check", {
        cache: "no-store",
        signal: controller.signal,
      });
      if (session.status === 401) {
        if (current === scopeGeneration.current) expired();
        return;
      }
      if (!session.ok || (await session.json()).authenticated !== true)
        throw new Error();
      if (
        current !== scopeGeneration.current ||
        controller.signal.aborted ||
        document.visibilityState !== "visible"
      )
        return;
      setApprovalScope({ digest: result.digest, text: result.text });
      setScopeStatus(scopeReceived);
    } catch {
      if (current === scopeGeneration.current)
        setScopeStatus(
          "Approval scope unavailable. No owner command is available.",
        );
    } finally {
      clearTimeout(timer);
      if (scopeRequest.current === controller) scopeRequest.current = undefined;
    }
  }

  useEffect(() => {
    let generation = 0;
    let controller: AbortController | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let cached: (Proposal & { canApprove: boolean }) | undefined;
    const hide = () => {
      if (disclosure.current) disclosureOpen.current = disclosure.current.open;
      navigation.remember();
      generation++;
      controller?.abort();
      if (timer) clearTimeout(timer);
      setVisible(false);
    };
    const check = async (
      intent: "initial" | "passive" | "foreground" | "retry",
    ) => {
      hide();
      if (document.visibilityState !== "visible") return;
      const current = generation;
      controller = new AbortController();
      const active = controller;
      const signal = active.signal;
      const timeout = setTimeout(() => active.abort(), 11000);
      // Keep Retry mounted during foreground reads, even before a proposal is cached.
      setRetrying(intent === "retry" || (intent === "foreground" && !cached));
      try {
        if (!cached) {
          const response = await fetch("/api/kernel/owner", {
            cache: "no-store",
            signal,
          });
          if (response.status === 401) {
            if (current === generation) expired();
            return;
          }
          if (current !== generation) return;
          signal.throwIfAborted();
          if (response.status === 503) {
            setStatus("busy");
            return;
          }
          if (!response.ok) throw new Error();
          const result = (await response.json()) as {
            status: unknown;
            actions: unknown;
            scope?: unknown;
            digest?: unknown;
            text?: unknown;
            forgejoSubjects?: unknown;
          };
          if (current !== generation) return;
          if (signal.aborted) throw new Error();
          if (
            !Array.isArray(result.actions) ||
            (result.actions.length !== 0 &&
              !(result.actions.length === 1 && result.actions[0] === "approve"))
          )
            throw new Error();
          if (
            result.status === "connected" &&
            typeof result.scope === "string" &&
            typeof result.digest === "string" &&
            /^[0-9a-f]{64}$/.test(result.digest) &&
            typeof result.text === "string"
          ) {
            cached = {
              scope: result.scope,
              digest: result.digest,
              text: result.text,
              forgejoSubjects: Array.isArray(result.forgejoSubjects)
                ? result.forgejoSubjects.slice(0, MAX_FORGEJO_SUBJECTS)
                : [],
              canApprove: result.actions.length === 1,
            };
          } else if (
            result.status === "unavailable" ||
            result.status === "disconnected" ||
            result.status === "unsupported" ||
            result.status === "invalid"
          ) {
            if (
              result.status !== "disconnected" &&
              document.activeElement === retryButton.current
            )
              navigation.fallback.current?.focus();
            setStatus(result.status);
            return;
          } else throw new Error();
        }
        const response = await fetch("/api/kernel/session-check", {
          cache: "no-store",
          signal,
        });
        if (current !== generation) return;
        if (signal.aborted) throw new Error();
        if (response.status === 401) {
          navigation.discard();
          disclosureOpen.current = false;
          expired();
          return;
        }
        if (!response.ok || (await response.json()).authenticated !== true)
          throw new Error();
        if (current !== generation || document.visibilityState !== "visible")
          return;
        if (signal.aborted) throw new Error();
        // A passive recovery removes Retry only once its check has succeeded.
        if (document.activeElement === retryButton.current)
          navigation.fallback.current?.focus();
        setProposal(cached);
        setCanApprove(cached.canApprove);
        setStatus("connected");
        setVisible(true);
        timer = setTimeout(() => void check("passive"), 10000);
      } catch {
        if (current === generation) {
          disclosureOpen.current = false;
          setStatus("disconnected");
          if (cached && document.visibilityState === "visible")
            timer = setTimeout(() => void check("passive"), 10000);
        }
      } finally {
        clearTimeout(timeout);
        if (current === generation) setRetrying(false);
      }
    };
    const visibility = () => {
      if (document.visibilityState === "visible") void check("foreground");
      else {
        hide();
        setRetrying(false);
      }
    };
    document.addEventListener("visibilitychange", visibility);
    retryProposal.current = () => void check("retry");
    void check("initial");
    return () => {
      hide();
      retryProposal.current = undefined;
      document.removeEventListener("visibilitychange", visibility);
    };
  }, []);

  const forgejoLinks =
    proposal?.forgejoSubjects.flatMap((subject) => {
      const routes = forgejoSubjectRoutes(subject);
      return routes ? [routes] : [];
    }) ?? [];

  return (
    <section aria-labelledby="kernel-owner-heading" ref={navigation.scope}>
      <h2 id="kernel-owner-heading" tabIndex={-1} ref={navigation.fallback}>
        Kernel owner actions
      </h2>
      <p role="status">
        {status === "checking" || retrying
          ? "Checking owner capability."
          : status === "unavailable"
            ? "Unavailable: no verified Kernel owner capability is connected. Console login does not grant Kernel authority."
            : status === "connected"
              ? `Verified proposal received when this view opened; it may have changed. Reload to recheck. ${canApprove ? "Approval requires a fresh review." : "No owner commands are available."}`
              : status === "unsupported"
                ? "Console does not support this Kernel proposal format. No owner commands are available."
                : status === "invalid"
                  ? "Kernel returned an invalid or oversized proposal response. No owner commands are available."
                  : status === "busy"
                    ? "Kernel read busy. Retry the proposal when the current read finishes."
                    : "Kernel proposal unavailable: the channel disconnected or refused the read. No owner commands are available."}
      </p>
      {(status === "busy" || status === "disconnected") && (
        <button
          type="button"
          ref={retryButton}
          data-navigation-focus="proposal-retry"
          aria-disabled={retrying}
          onClick={() => {
            if (!retrying) retryProposal.current?.();
          }}
        >
          Retry Kernel proposal
        </button>
      )}
      {proposal && status === "connected" && visible && (
        <>
          <p>Scope: {proposal.scope}</p>
          <p>SHA-256: {proposal.digest}</p>
          <p>
            Proposal declarations are untrusted and are not effective host
            policy. Effective host policy is unknown; this view is not an
            approval.
          </p>
          {forgejoLinks.length > 0 ? (
            <details ref={disclosure} open={disclosureOpen.current}>
              <summary data-navigation-focus="forgejo-references">
                Forgejo proposal references
              </summary>
              <p>
                Destination: <code>{FORGEJO_ORIGIN}</code>. Up to{" "}
                {MAX_FORGEJO_SUBJECTS} recorded subjects are linked. Opening a
                link shares only its destination with Forgejo; Forgejo checks
                access separately. These references do not verify current issue
                or candidate state.
              </p>
              <ul>
                {forgejoLinks.map(
                  ({ repository, issue, issueHref, baseHref }) => (
                    <li key={`${issueHref}:${baseHref}`}>
                      <a
                        href={issueHref}
                        data-navigation-focus={`${issueHref}:${baseHref}:issue`}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        Open Forgejo issue{" "}
                        <code>
                          {repository}#{issue}
                        </code>{" "}
                        (new tab)
                      </a>
                      {baseHref && (
                        <>
                          {"; "}
                          <a
                            href={baseHref}
                            data-navigation-focus={`${issueHref}:${baseHref}:base`}
                            target="_blank"
                            rel="noopener noreferrer"
                          >
                            Open recorded base{" "}
                            <code>{baseHref.slice(-40)}</code> (new tab)
                          </a>
                        </>
                      )}
                    </li>
                  ),
                )}
              </ul>
            </details>
          ) : (
            <p>No supported Forgejo proposal links are available.</p>
          )}
          <pre>{proposal.text}</pre>
          <button
            type="button"
            data-navigation-focus="inspect-approval-scope"
            onClick={() => void readApprovalScope()}
          >
            Inspect approval scope
          </button>
          {approvalScope && (
            <>
              {scopeStatus !== scopeReceived && <p>{scopeReceived}</p>}
              <p>Approval scope SHA-256: {approvalScope.digest}</p>
              <p>
                The scope is untrusted producer data. A digest does not verify
                producer identity or grant authority.
              </p>
              <pre>{approvalScope.text}</pre>
            </>
          )}
        </>
      )}
      <p role="status">
        {scopeStatus === scopeReceived && !visible ? "" : scopeStatus}
      </p>
      {approvalScope && !visible && status === "connected" && (
        <p>
          Approval scope evidence is temporarily hidden while Console checks the
          session.
        </p>
      )}
      {scopeStatus === scopeInterrupted &&
        status === "disconnected" &&
        !retrying && (
          <p>Retry Kernel proposal before inspecting the scope again.</p>
        )}
      <KernelApprovalPanel
        visible={!!proposal && canApprove && visible && status === "connected"}
        proposalCheckFailed={status === "disconnected" && !retrying}
        scope={proposal?.scope ?? ""}
        proposalDigest={proposal?.digest ?? ""}
        expired={expired}
      />
    </section>
  );
}

type HistoryEntry = {
  receiptPending: boolean;
  commandId: string;
  scope: string;
  producer?: string;
  recipient?: string;
  action: string;
  outcome: "unknown" | "historical" | "refused";
  canReplay: boolean;
  canRecover: boolean;
  approval: {
    revision: string;
    proposalDigest: string;
    scopeDigest: string;
    decisionId: string;
    requestedExpiry: string;
  } | null;
  receipt: {
    status: string;
    settlement: string | null;
    decisionId?: string;
    specDigest?: string;
    effectiveExpiry?: string;
  } | null;
};

function KernelApprovalPanel({
  visible,
  proposalCheckFailed,
  scope,
  proposalDigest,
  expired,
}: {
  visible: boolean;
  proposalCheckFailed: boolean;
  scope: string;
  proposalDigest: string;
  expired: () => void;
}) {
  const [expiry, setExpiry] = useState("");
  const [deadlineRejected, setDeadlineRejected] = useState(false);
  const expiryInput = useRef<HTMLInputElement>(null);
  const formatProblem = expiryProblem(expiry);
  const expiryError = deadlineRejected
    ? "The requested expiry has passed. Enter a later value in the producer's clock units."
    : expiry
      ? formatProblem
      : "";
  const [message, setMessage] = useState("");
  const [checkedCommand, setCheckedCommand] = useState<string>();
  const [review, setReview] = useState<{
    review: string;
    scopeDigest: string;
    revision: string;
    status: string;
    approvalExpiry: string;
    text: string;
  }>();
  const [pending, setPending] = useState(false);
  const [history, setHistory] = useState<HistoryEntry[]>();
  const [historyMessage, setHistoryMessage] = useState("");
  const [preparationMessage, setPreparationMessage] = useState("");
  const confirmControl = useRef<HTMLButtonElement>(null);
  const [historyVisible, setHistoryVisible] = useState(false);
  const historyNavigation = useNavigationFocus(
    historyVisible || !history,
    "data-history-focus",
  );
  const historyHeading = historyNavigation.fallback;
  const generation = useRef(0);
  const active = useRef<AbortController | undefined>(undefined);
  useEffect(() => {
    const clear = () => {
      generation.current++;
      active.current?.abort();
      setReview(undefined);
      setPending(false);
      setHistory(undefined);
      setHistoryVisible(false);
      setHistoryMessage((current) =>
        current === "Reading command history."
          ? "Command history read interrupted. Inspect command history again."
          : "",
      );
      setPreparationMessage((current) =>
        current === "Reading current review evidence."
          ? "Approval review interrupted. Review again; no approval was sent."
          : "",
      );
      setMessage((current) =>
        isCheckingOutcome(current)
          ? unknownCheckOutcome
          : current === submittingApproval
            ? interruptedApproval
            : current,
      );
    };
    const visibility = () => {
      if (document.visibilityState === "visible") historyNavigation.restore();
      else {
        historyNavigation.remember();
        clear();
      }
    };
    document.addEventListener("visibilitychange", visibility);
    return () => {
      document.removeEventListener("visibilitychange", visibility);
      clear();
    };
  }, []);

  useEffect(() => {
    if (!history) return;
    const controller = new AbortController();
    let deadline: ReturnType<typeof setTimeout> | undefined;
    const unavailable = () => {
      setHistory(undefined);
      setHistoryMessage(
        "Command history unavailable. Inspect command history again.",
      );
    };
    const timer = setTimeout(async () => {
      historyNavigation.remember();
      setHistoryVisible(false);
      setHistoryMessage("");
      deadline = setTimeout(() => {
        controller.abort();
        unavailable();
      }, 5000);
      try {
        const response = await fetch("/api/kernel/session-check", {
          cache: "no-store",
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        if (response.status === 401) {
          setHistory(undefined);
          expired();
          return;
        }
        if (!response.ok || (await response.json()).authenticated !== true)
          throw new Error();
        if (
          !controller.signal.aborted &&
          document.visibilityState === "visible"
        ) {
          setHistoryVisible(true);
          setHistory([...history]);
        }
      } catch {
        if (!controller.signal.aborted) unavailable();
      } finally {
        clearTimeout(deadline);
      }
    }, 10000);
    return () => {
      clearTimeout(timer);
      clearTimeout(deadline);
      controller.abort();
    };
  }, [history, expired]);

  async function prepare() {
    if (pending || !visible || formatProblem || deadlineRejected) return;
    const current = ++generation.current;
    active.current?.abort();
    const controller = new AbortController();
    active.current = controller;
    const timeout = setTimeout(() => controller.abort(), 10000);
    setReview(undefined);
    setPending(true);
    setPreparationMessage("Reading current review evidence.");
    try {
      const response = await fetch("/api/kernel/owner-review", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ expires_at: expiry }),
        cache: "no-store",
        signal: controller.signal,
      });
      if (response.status === 401) {
        if (current === generation.current) expired();
        return;
      }
      if (response.status === 409) {
        const refusal = (await response.json()) as { error?: unknown };
        if (current === generation.current) {
          if (refusal.error === "Approval deadline expired") {
            setDeadlineRejected(true);
            setPreparationMessage(
              "The requested expiry has passed. No approval was sent.",
            );
            if (
              document.activeElement?.getAttribute("data-navigation-focus") ===
              "review-approval"
            )
              expiryInput.current?.focus();
            return;
          }
          setPreparationMessage(
            refusal.error === "Unresolved command; inspect history"
              ? "A previous command is unresolved; inspect command history. No approval was sent."
              : "The proposal changed during review. No approval was sent.",
          );
        }
        return;
      }
      if (!response.ok) throw new Error();
      const result = (await response.json()) as Record<string, unknown>;
      if (
        typeof result.review !== "string" ||
        !/^[0-9a-f]{64}$/.test(result.review) ||
        result.scope !== scope ||
        result.proposalDigest !== proposalDigest ||
        typeof result.scopeDigest !== "string" ||
        !/^[0-9a-f]{64}$/.test(result.scopeDigest) ||
        typeof result.revision !== "string" ||
        !/^(?:-1|0|[1-9][0-9]*)$/.test(result.revision) ||
        typeof result.status !== "string" ||
        result.approvalExpiry !== expiry ||
        typeof result.text !== "string"
      )
        throw new Error();
      const session = await fetch("/api/kernel/session-check", {
        cache: "no-store",
        signal: controller.signal,
      });
      if (session.status === 401) {
        if (current === generation.current) expired();
        return;
      }
      if (!session.ok || (await session.json()).authenticated !== true)
        throw new Error();
      if (
        current !== generation.current ||
        controller.signal.aborted ||
        document.visibilityState !== "visible"
      )
        return;
      setReview({
        review: result.review,
        scopeDigest: result.scopeDigest,
        revision: result.revision,
        status: result.status,
        approvalExpiry: expiry,
        text: result.text,
      });
      setPreparationMessage("");
    } catch {
      if (current === generation.current)
        setPreparationMessage("Review unavailable; no approval was sent.");
    } finally {
      clearTimeout(timeout);
      if (current === generation.current) setPending(false);
    }
  }

  async function approve() {
    if (!review || pending || !visible) return;
    const current = ++generation.current;
    const selected = review;
    setCheckedCommand(undefined);
    if (document.activeElement === confirmControl.current)
      historyHeading.current?.focus();
    setHistory(undefined);
    setHistoryVisible(false);
    setHistoryMessage("");
    setReview(undefined);
    setPending(true);
    setMessage(submittingApproval);
    const controller = new AbortController();
    active.current = controller;
    const timeout = setTimeout(() => controller.abort(), 10000);
    try {
      const response = await fetch("/api/kernel/owner", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "approve", review: selected.review }),
        cache: "no-store",
        signal: controller.signal,
      });
      if (current !== generation.current) return;
      if (response.status === 401) {
        expired();
        return;
      }
      if (response.status === 409) {
        setMessage("Review expired or changed; no approval was sent.");
        return;
      }
      if (response.status === 503) {
        const refusal = (await response.json()) as {
          error?: unknown;
          kind?: unknown;
        };
        if (current !== generation.current) return;
        if (refusal.error === "Owner channel busy; no command sent") {
          setMessage(
            "The owner channel was busy; no approval was sent. Review again when it is available.",
          );
          return;
        }
        if (refusal.kind === "not-sent") {
          setMessage(
            "No approval was sent. Review again when the owner channel is available.",
          );
          return;
        }
      }
      if (!response.ok) throw new Error();
      const result = (await response.json()) as {
        kind?: unknown;
        action?: unknown;
      };
      if (current !== generation.current) return;
      setMessage(
        result.kind === "historical-receipt-shape" &&
          result.action === "approve"
          ? "A historical approval receipt was returned. It is not proof of a current grant or observed effect."
          : "Approval outcome is unknown; do not retry blindly. Check command history and producer evidence.",
      );
    } catch {
      if (current === generation.current) setMessage(interruptedApproval);
    } finally {
      clearTimeout(timeout);
      if (current === generation.current) setPending(false);
    }
  }

  async function readHistory() {
    if (pending || document.visibilityState !== "visible") return;
    const current = ++generation.current;
    active.current?.abort();
    const controller = new AbortController();
    active.current = controller;
    const timeout = setTimeout(() => controller.abort(), 10000);
    setHistory(undefined);
    setReview(undefined);
    setPreparationMessage("");
    setHistoryMessage("Reading command history.");
    setPending(true);
    try {
      const response = await fetch("/api/kernel/owner-journal", {
        cache: "no-store",
        signal: controller.signal,
      });
      if (response.status === 401) {
        if (current === generation.current) expired();
        return;
      }
      if (!response.ok) throw new Error();
      const result = (await response.json()) as {
        status?: unknown;
        commands?: unknown;
      };
      if (
        result.status !== "available" ||
        !Array.isArray(result.commands) ||
        result.commands.length > 128
      )
        throw new Error();
      const commands = result.commands.map((item: unknown): HistoryEntry => {
        if (
          !item ||
          typeof item !== "object" ||
          !("commandId" in item) ||
          !("scope" in item) ||
          !("action" in item) ||
          !("outcome" in item) ||
          !("canReplay" in item) ||
          !("approval" in item) ||
          !("receipt" in item) ||
          typeof item.commandId !== "string" ||
          typeof item.scope !== "string" ||
          typeof item.action !== "string" ||
          typeof item.canReplay !== "boolean" ||
          (item.outcome !== "unknown" &&
            item.outcome !== "historical" &&
            item.outcome !== "refused")
        )
          throw new Error();
        const approval = item.approval;
        if (item.action === "approve") {
          if (
            !approval ||
            typeof approval !== "object" ||
            !("revision" in approval) ||
            typeof approval.revision !== "string" ||
            !/^(?:-1|0|[1-9][0-9]*)$/.test(approval.revision) ||
            !("proposalDigest" in approval) ||
            typeof approval.proposalDigest !== "string" ||
            !/^[0-9a-f]{64}$/.test(approval.proposalDigest) ||
            !("scopeDigest" in approval) ||
            typeof approval.scopeDigest !== "string" ||
            !/^[0-9a-f]{64}$/.test(approval.scopeDigest) ||
            !("decisionId" in approval) ||
            typeof approval.decisionId !== "string" ||
            !approval.decisionId.trim() ||
            !("requestedExpiry" in approval) ||
            typeof approval.requestedExpiry !== "string" ||
            !/^[1-9][0-9]*$/.test(approval.requestedExpiry)
          )
            throw new Error();
        } else if (approval !== null) throw new Error();
        const receipt = item.receipt;
        if (item.outcome === "historical") {
          if (
            !receipt ||
            typeof receipt !== "object" ||
            !("action" in receipt) ||
            receipt.action !== item.action ||
            !("status" in receipt) ||
            typeof receipt.status !== "string" ||
            !("settlement" in receipt) ||
            (receipt.settlement !== null &&
              typeof receipt.settlement !== "string") ||
            (item.action === "approve" &&
              (!("decisionId" in receipt) ||
                typeof receipt.decisionId !== "string" ||
                !("specDigest" in receipt) ||
                typeof receipt.specDigest !== "string" ||
                !/^[0-9a-f]{64}$/.test(receipt.specDigest) ||
                !("effectiveExpiry" in receipt) ||
                typeof receipt.effectiveExpiry !== "string" ||
                !/^[1-9][0-9]*$/.test(receipt.effectiveExpiry)))
          )
            throw new Error();
        } else if (receipt !== null) throw new Error();
        return {
          commandId: item.commandId,
          scope: item.scope,
          action: item.action,
          outcome: item.outcome,
          receiptPending:
            item.outcome === "unknown" &&
            "receiptPending" in item &&
            item.receiptPending === true,
          canReplay: item.canReplay,
          canRecover: "canRecover" in item && item.canRecover === true,
          ...("producer" in item &&
          typeof item.producer === "string" &&
          "recipient" in item &&
          typeof item.recipient === "string"
            ? { producer: item.producer, recipient: item.recipient }
            : {}),
          approval: approval as {
            revision: string;
            proposalDigest: string;
            scopeDigest: string;
            decisionId: string;
            requestedExpiry: string;
          } | null,
          receipt: receipt as {
            status: string;
            settlement: string | null;
            decisionId?: string;
            specDigest?: string;
            effectiveExpiry?: string;
          } | null,
        };
      });
      const session = await fetch("/api/kernel/session-check", {
        cache: "no-store",
        signal: controller.signal,
      });
      if (session.status === 401) {
        if (current === generation.current) expired();
        return;
      }
      if (!session.ok || (await session.json()).authenticated !== true)
        throw new Error();
      if (
        current !== generation.current ||
        controller.signal.aborted ||
        document.visibilityState !== "visible"
      )
        return;
      setHistory(commands);
      setHistoryVisible(true);
      setHistoryMessage(
        commands.length === 0 ? emptyHistoryMessage : "Command history read.",
      );
    } catch {
      if (current === generation.current)
        setHistoryMessage("Command history unavailable.");
    } finally {
      clearTimeout(timeout);
      if (current === generation.current) setPending(false);
    }
  }

  async function replay(
    commandId: string,
    readOnly: boolean,
    trigger: HTMLButtonElement,
  ) {
    if (pending || document.visibilityState !== "visible") return;
    const current = ++generation.current;
    if (document.activeElement === trigger) historyHeading.current?.focus();
    setHistory(undefined);
    setHistoryMessage("");
    setPending(true);
    setCheckedCommand(commandId);
    setMessage(readOnly ? readingDisposition : checkingReceipt);
    const controller = new AbortController();
    active.current = controller;
    const timeout = setTimeout(() => controller.abort(), 10000);
    try {
      const response = await fetch("/api/kernel/owner-replay", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ commandId }),
        cache: "no-store",
        signal: controller.signal,
      });
      if (current !== generation.current) return;
      if (response.status === 401) {
        expired();
        return;
      }
      if (response.status === 409) {
        setMessage(
          "No authorized outcome was available. Inspect command history for the matching entry.",
        );
        return;
      }
      if (!response.ok) throw new Error();
      const result = (await response.json()) as { kind?: unknown };
      if (current !== generation.current) return;
      setMessage(
        result.kind === "historical-receipt-shape"
          ? "A historical receipt was returned; it is not proof of current authority or an effect."
          : result.kind === "terminal-refusal"
            ? staleApprovalRefusal
            : result.kind === "intent-recorded"
              ? "Kernel recorded the intent without a receipt. The outcome remains unknown."
              : unknownCheckOutcome,
      );
    } catch {
      if (current === generation.current) setMessage(unknownCheckOutcome);
    } finally {
      clearTimeout(timeout);
      if (current === generation.current) setPending(false);
    }
  }

  const visibleCheckedCommand =
    historyVisible &&
    history?.some((entry) => entry.commandId === checkedCommand)
      ? checkedCommand
      : undefined;

  return (
    <>
      <p role="status">
        {review
          ? proposalCheckFailed
            ? "Approval review hidden because the session could not be confirmed. Retry Kernel proposal to check again."
            : "Approval review prepared."
          : preparationMessage}
      </p>
      {review && !visible && !proposalCheckFailed && (
        <p>Waiting for the session check before showing the values.</p>
      )}
      <section aria-label="Review approval" hidden={!visible}>
        <h3>Review approval</h3>
        <p id="kernel-approval-expiry-format">
          Enter the expiry in the producer's clock units: 1 to 19 digits,
          starting with 1 to 9, up to 9223372036854775807. The producer may cap
          it to earlier evidence expiry.
        </p>
        <label htmlFor="kernel-approval-expiry">
          Requested producer expiry
        </label>
        <input
          id="kernel-approval-expiry"
          ref={expiryInput}
          data-navigation-focus="approval-expiry"
          inputMode="numeric"
          readOnly={pending}
          aria-invalid={Boolean(expiryError) || undefined}
          aria-describedby={
            expiryError
              ? "kernel-approval-expiry-format kernel-approval-expiry-error"
              : "kernel-approval-expiry-format"
          }
          value={expiry}
          onChange={(event) => {
            generation.current++;
            active.current?.abort();
            setPending(false);
            setExpiry(event.target.value);
            setDeadlineRejected(false);
            setReview(undefined);
            setPreparationMessage("");
          }}
        />
        <p id="kernel-approval-expiry-error" role="status">
          {expiryError}
        </p>
        <button
          type="button"
          data-navigation-focus="review-approval"
          aria-disabled={pending || Boolean(formatProblem) || deadlineRejected}
          onClick={() => void prepare()}
        >
          Review exact approval
        </button>
        {review && visible && (
          <>
            <p>
              Review these exact values before confirming. The producer may
              refuse stale or unauthorized requests.
            </p>
            <p>Bound program: {scope}</p>
            <p>
              Observed revision: {review.revision} ({review.status})
            </p>
            <p>Proposal SHA-256: {proposalDigest}</p>
            <p>Approval scope SHA-256: {review.scopeDigest}</p>
            <p>Requested producer expiry: {review.approvalExpiry}</p>
            <p>
              This approval may authorize the producer to create or amend the
              program under the scope below. A receipt does not prove execution
              or settlement.
            </p>
            <pre>{review.text}</pre>
            <button
              type="button"
              data-navigation-focus="confirm-approval"
              data-focus-fallback-only
              ref={confirmControl}
              disabled={pending}
              onClick={() => void approve()}
            >
              Confirm approval
            </button>
          </>
        )}
      </section>
      <section
        aria-labelledby="kernel-command-history-heading"
        ref={historyNavigation.scope}
      >
        <h3
          id="kernel-command-history-heading"
          ref={historyHeading}
          tabIndex={-1}
        >
          Command history
        </h3>
        <button
          type="button"
          aria-disabled={pending}
          onClick={() => void readHistory()}
        >
          Inspect command history
        </button>
        <p>
          {visibleCheckedCommand !== undefined && (
            <span id="kernel-outcome-subject">
              Command <code>{JSON.stringify(visibleCheckedCommand)}</code>.{" "}
            </span>
          )}
          <span
            role="status"
            aria-describedby={
              visibleCheckedCommand !== undefined
                ? "kernel-outcome-subject"
                : undefined
            }
          >
            {message &&
              checkedCommand !== undefined &&
              (isCheckingOutcome(message)
                ? "Outcome check: "
                : "Previous outcome check: ")}
            {message}
          </span>
        </p>
        <p role="status">
          {historyMessage === emptyHistoryMessage && !historyVisible
            ? ""
            : historyMessage}
        </p>
        {history && !historyVisible && (
          <p>
            Command history is temporarily hidden while Console checks the
            session.
          </p>
        )}
        {history?.length === 0 &&
          historyVisible &&
          historyMessage !== emptyHistoryMessage && (
            <p>{emptyHistoryMessage}</p>
          )}
        {history && historyVisible && history.length > 0 && (
          <p>
            Command history is local evidence, not proof of current authority or
            effects.
          </p>
        )}
        {history && historyVisible && history.length > 0 && (
          <ul>
            {history.map((entry) => (
              <li key={entry.commandId}>
                Scope: {entry.scope}; {entry.action}:{" "}
                {entry.receiptPending
                  ? "verified outcome awaiting local save; inspect command history again, do not resend"
                  : entry.outcome === "unknown"
                    ? "outcome unknown; do not retry blindly"
                    : entry.outcome === "refused"
                      ? "terminal refusal: stale revision; not executed"
                      : "historical receipt only"}{" "}
                (command {entry.commandId}){" "}
                <p>
                  {entry.producer
                    ? `Producer: ${entry.producer}; recipient: ${entry.recipient}`
                    : "Legacy entry: producer pairing not recorded"}
                </p>
                {entry.approval && (
                  <div>
                    <p>Reviewed revision: {entry.approval.revision}</p>
                    <p>Proposal SHA-256: {entry.approval.proposalDigest}</p>
                    <p>Approval scope SHA-256: {entry.approval.scopeDigest}</p>
                    <p>Decision ID: {entry.approval.decisionId}</p>
                    <p>
                      Requested producer expiry:{" "}
                      {entry.approval.requestedExpiry}
                    </p>
                  </div>
                )}
                {entry.receipt && (
                  <div>
                    <p>Receipt status: {entry.receipt.status}</p>
                    {entry.receipt.settlement && (
                      <p>Receipt settlement: {entry.receipt.settlement}</p>
                    )}
                    {entry.receipt.decisionId && (
                      <p>Receipt decision ID: {entry.receipt.decisionId}</p>
                    )}
                    {entry.receipt.specDigest && (
                      <p>Receipt spec SHA-256: {entry.receipt.specDigest}</p>
                    )}
                    {entry.receipt.effectiveExpiry && (
                      <p>
                        Receipt effective expiry:{" "}
                        {entry.receipt.effectiveExpiry}
                      </p>
                    )}
                  </div>
                )}
                {entry.canRecover &&
                entry.outcome === "unknown" &&
                !entry.receiptPending ? (
                  <button
                    type="button"
                    data-history-focus={`disposition:${entry.commandId}`}
                    disabled={pending}
                    onClick={(event) =>
                      void replay(entry.commandId, true, event.currentTarget)
                    }
                  >
                    Read approval disposition
                  </button>
                ) : (
                  entry.canReplay &&
                  !entry.receiptPending &&
                  entry.outcome === "unknown" && (
                    <>
                      <p>
                        The original channel reported an existing intent without
                        a receipt. Checking resends the exact same command on
                        that channel; it does not create new authority. This
                        option is unavailable after losing the channel or
                        restarting.
                      </p>
                      <button
                        type="button"
                        data-history-focus={`receipt:${entry.commandId}`}
                        disabled={pending}
                        onClick={(event) =>
                          void replay(
                            entry.commandId,
                            false,
                            event.currentTarget,
                          )
                        }
                      >
                        Check original receipt
                      </button>
                    </>
                  )
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}
