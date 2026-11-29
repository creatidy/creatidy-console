import type {
  createLocalOwnerTransport,
  KernelCorrelation,
  KernelDecision,
} from "../server/kernel-owner-transport";

export type Snapshot = Awaited<
  ReturnType<ReturnType<typeof createLocalOwnerTransport>["readSnapshot"]>
>;

function fact(value: string | null | undefined) {
  return value === "" ? "(empty string)" : (value ?? "unavailable");
}

function Reference({ value }: { value: string | null | undefined }) {
  // ASCII-only JSON keeps visually equivalent Unicode spellings distinguishable.
  const exact =
    value == null
      ? "unavailable"
      : JSON.stringify(value).replace(
          /[^\x20-\x7e]/g,
          (unit) => `\\u${unit.charCodeAt(0).toString(16).padStart(4, "0")}`,
        );
  return <code className="kernel-reference">{exact}</code>;
}

function Decision({
  record,
  target,
}: {
  record: KernelDecision;
  target?: string | undefined;
}) {
  return (
    <li
      id={target}
      data-kernel-decision={target}
      tabIndex={target ? -1 : undefined}
    >
      <strong>{fact(record.status)}</strong> (applicability:{" "}
      {record.applicability}); source: <code>{record.source}</code>; attempt:{" "}
      <Reference value={record.attempt} />.
      {record.decisionId !== undefined && (
        <>
          {" "}
          Decision: <Reference value={record.decisionId} />.
        </>
      )}
      {record.reviewOperationId !== undefined && (
        <>
          {" "}
          Review operation: <Reference value={record.reviewOperationId} />.
        </>
      )}
      {record.commandId !== undefined && (
        <>
          {" "}
          Recorded command key: <Reference value={record.commandId} />. Exact
          command correlation unavailable; the command actor binding is not
          supplied.
        </>
      )}
    </li>
  );
}

function Correlation({ record }: { record: KernelCorrelation }) {
  return (
    <li>
      Attempt: <Reference value={record.attempt} />; workspace reference:{" "}
      <Reference value={record.workspaceReference} />; candidate head:{" "}
      <Reference value={record.candidateHead} />; candidate scope:{" "}
      <Reference value={record.candidateScope} />; runtime handle:{" "}
      {record.runtimeHandlePresent ? "present, hidden" : "unavailable"}.
    </li>
  );
}

function LineageRecords({ snapshot }: { snapshot: Snapshot }) {
  const units = snapshot.workUnits.filter((row) => row !== null);
  const attempts = snapshot.attempts.filter((row) => row !== null);
  const decisions = snapshot.decisions.filter((row) => row !== null);
  const decisionTargets = new Map(
    decisions.map((row, index) => [row, `kernel-decision-${index}`]),
  );
  const correlations = snapshot.correlations.filter((row) => row !== null);
  const unitIds = new Set(units.map(([id]) => id));
  const attemptIds = new Set(attempts.map(([id]) => id));
  const anchoredAttempts = new Set<string>();
  const otherAttempts = attempts.filter(([, unit]) => !unitIds.has(unit));
  const otherDecisions = decisions.filter(
    ({ attempt }) => !attemptIds.has(attempt),
  );
  const otherCorrelations = correlations.filter(
    ({ attempt }) => !attemptIds.has(attempt),
  );

  function attemptFact(
    [id, unit, status, actor]: (typeof attempts)[number],
    index: number,
  ) {
    const references = correlations.filter((row) => row.attempt === id);
    const outcomes = decisions.filter((row) => row.attempt === id);
    const anchorOutcomes = id != null && !anchoredAttempts.has(id);
    if (id != null) anchoredAttempts.add(id);
    return (
      <li key={index}>
        Attempt <Reference value={id} />: {status}; work unit:{" "}
        <Reference value={unit} />; actor: <Reference value={actor} />.
        {references.length ? (
          <ul>
            {references.map((record, index) => (
              <Correlation key={index} record={record} />
            ))}
          </ul>
        ) : (
          <p>
            Workspace, runtime and candidate evidence unavailable in this
            sample.
          </p>
        )}
        {outcomes.length ? (
          <ul>
            {outcomes.map((record, index) => (
              <Decision
                key={index}
                record={record}
                target={
                  anchorOutcomes ? decisionTargets.get(record) : undefined
                }
              />
            ))}
          </ul>
        ) : (
          <p>
            No readable decision or outcome matched this attempt in the sample.
          </p>
        )}
      </li>
    );
  }

  return (
    <>
      <h3>Sampled work units</h3>
      {!units.length && <p>No readable work unit records in this window.</p>}
      <ul>
        {units.map(([id, status, active, satisfaction], index) => {
          const unitAttempts = attempts.filter(([, unit]) => unit === id);
          return (
            <li key={index}>
              Work unit <Reference value={id} />: {status}; active attempt:{" "}
              <Reference value={active} />; recorded satisfaction reference:{" "}
              <Reference value={satisfaction} />.
              {active != null &&
                !unitAttempts.some(([attempt]) => attempt === active) && (
                  <p>
                    The active attempt record is unavailable in this sample.
                  </p>
                )}
              {unitAttempts.length ? (
                <ul>{unitAttempts.map(attemptFact)}</ul>
              ) : (
                <p>No attempt records sampled for this work unit.</p>
              )}
            </li>
          );
        })}
      </ul>
      {(otherAttempts.length > 0 ||
        otherCorrelations.length > 0 ||
        otherDecisions.length > 0) && (
        <>
          <h3>
            Records without a matching work unit or attempt in this sample
          </h3>
          <p>
            Collections are paged independently. A related record may be outside
            this window, omitted, or not supplied.
          </p>
          <ul>
            {otherAttempts.map(attemptFact)}
            {otherCorrelations.map((record, index) => (
              <Correlation key={`reference-${index}`} record={record} />
            ))}
            {otherDecisions.map((record, index) => (
              <Decision
                key={`decision-${index}`}
                record={record}
                target={decisionTargets.get(record)}
              />
            ))}
          </ul>
        </>
      )}
      {(units.length < snapshot.workUnits.length ||
        attempts.length < snapshot.attempts.length ||
        decisions.length < snapshot.decisions.length ||
        correlations.length < snapshot.correlations.length) && (
        <p>
          Oversized records omitted: {snapshot.workUnits.length - units.length}{" "}
          work units, {snapshot.attempts.length - attempts.length} attempts,{" "}
          {snapshot.decisions.length - decisions.length} decisions,{" "}
          {snapshot.correlations.length - correlations.length} correlations.
        </p>
      )}
    </>
  );
}

// Decision-required statuses of the Kernel local owner snapshot contract.
const decisionRequired = new Set([
  "owner_decision_needed",
  "comment",
  "invalid",
  "rejected",
  "review_unknown",
  "changes_requested",
]);

export default function KernelLineage({
  snapshot,
  visible,
}: {
  snapshot: Snapshot;
  visible: boolean;
}) {
  let ownerDecisions = 0,
    uncertainReviews = 0,
    otherPending = 0;
  let historical = 0,
    unknown = 0,
    unreadable = 0;
  const pending: { record: KernelDecision; target: string }[] = [];
  const exactPending = new Set<string>();
  const reviewRejections = new Map<string, Set<string>>();
  for (const row of snapshot.decisions) {
    if (
      row?.source !== "product-review" ||
      row.applicability !== "pending" ||
      !row.attempt ||
      row.decisionId !== `rejection:${row.attempt}` ||
      !row.status
    )
      continue;
    const statuses = reviewRejections.get(row.decisionId) ?? new Set<string>();
    statuses.add(row.status);
    reviewRejections.set(row.decisionId, statuses);
  }
  let readableIndex = -1;
  for (const row of snapshot.decisions) {
    if (row !== null) readableIndex++;
    if (row === null) unreadable++;
    else if (row.applicability === "unknown") unknown++;
    else if (row.applicability === "historical") historical++;
    else if (
      row.applicability === "pending" &&
      row.attempt &&
      row.decisionId &&
      row.status &&
      decisionRequired.has(row.status)
    ) {
      const isReport = row.source === "served-command";
      const rejection =
        isReport && row.decisionId === `rejection:${row.attempt}`
          ? reviewRejections.get(row.decisionId)
          : undefined;
      // The report may say rejected for a retained changes-requested review.
      // Keep the review row as evidence; never infer this alias in its absence.
      if (
        row.status === "rejected" &&
        rejection?.has("changes_requested") &&
        !rejection.has("rejected")
      )
        continue;
      const key = JSON.stringify([
        row.status === "review_unknown" && isReport
          ? "product-review-operation"
          : rejection?.has(row.status)
            ? "product-review"
            : row.source,
        row.attempt,
        row.decisionId,
        row.status,
      ]);
      if (exactPending.has(key)) continue;
      exactPending.add(key);
      pending.push({
        record: row,
        target: `kernel-decision-${readableIndex}`,
      });
      if (row.status === "owner_decision_needed") ownerDecisions++;
      else if (row.status === "review_unknown") uncertainReviews++;
      else otherPending++;
    }
  }
  return (
    <>
      {visible && (
        <>
          <p>
            {snapshot.status === "absent" ? (
              "No Program in this scope."
            ) : (
              <>
                Program status: <strong>{snapshot.status}</strong>; observed
                aggregate revision: <code>{snapshot.revision}</code>.
              </>
            )}
          </p>
          <p className="snapshot-attention">
            <strong>Attention in this sample:</strong>{" "}
            {snapshot.decisions.length === 0 &&
              "No decision records in this sample. "}
            {snapshot.decisions.length > 0 &&
              pending.length === 0 &&
              "No identified pending decisions in this sample. "}
            {ownerDecisions > 0 &&
              `Pending owner-decision records: ${ownerDecisions}. `}
            {uncertainReviews > 0 &&
              `Pending review records with an unknown outcome: ${uncertainReviews}. `}
            {otherPending > 0 &&
              `Other pending decision records: ${otherPending}. `}
            {unknown > 0 &&
              `Readable decision records with unknown applicability: ${unknown}. Whether they require action is unknown. `}
            {unreadable > 0 &&
              `Unreadable decision records: ${unreadable}. Their status and applicability are unavailable. `}
            {historical > 0 &&
              `Historical decision records: ${historical}. These are not pending. `}
            {snapshot.history === "gap" &&
              "Kernel progress has a recorded gap. "}
            {snapshot.history === "unknown" &&
              "Kernel progress continuity is unknown. "}
            {(snapshot.authorityCutoff === "expired" ||
              snapshot.authorityCutoff === "revoked") &&
              `Kernel reported work authority ${snapshot.authorityCutoff} in this sample. `}
            {(snapshot.authorityCutoff === "unknown" ||
              snapshot.authorityCutoff == null) &&
              "Kernel work-authority cutoff is unknown. "}
            This is not a complete action list or a grant to act.
          </p>
        </>
      )}
      {(!visible || pending.length > 0) && (
        <details data-kernel-attention>
          <summary>Review pending decisions in this sample</summary>
          {visible ? (
            <ul>
              {pending.map(({ record, target }) => (
                <li key={target}>
                  <strong>
                    {record.status === "owner_decision_needed"
                      ? "Owner decision needed"
                      : record.status === "review_unknown"
                        ? "Review outcome unknown"
                        : record.status === "changes_requested"
                          ? "Changes requested"
                          : "Other pending condition"}
                  </strong>
                  {". Decision "}
                  <a
                    id={`attention-${target}`}
                    data-kernel-decision={`attention-${target}`}
                    href={`#${target}`}
                    onClick={(event) => {
                      const destination = document.getElementById(target);
                      if (!destination) return;
                      event.preventDefault();
                      const disclosure = destination.closest("details");
                      if (disclosure) disclosure.open = true;
                      destination.focus();
                    }}
                  >
                    <Reference value={record.decisionId} />
                  </a>
                  {"; attempt "}
                  <Reference value={record.attempt} />
                </li>
              ))}
            </ul>
          ) : (
            <p>Checking the Console session before showing decisions.</p>
          )}
        </details>
      )}
      {visible && (
        <p>
          Showing up to eight pages starting at producer page{" "}
          {snapshot.startPage}.
        </p>
      )}
      <details>
        <summary>Inspect Kernel lineage and recorded evidence</summary>
        {visible ? (
          <>
            <p>
              Scope: <Reference value={snapshot.scope} />; current specification
              SHA-256 of the sampled Program:{" "}
              <code>{fact(snapshot.specDigest)}</code>.
            </p>
            <p>
              Projection epoch: <code>{snapshot.epoch}</code>; sequence:{" "}
              <code>{snapshot.sequence}</code>. The epoch is not a verified
              producer identity.
            </p>
            <p>
              Progress continuity for this descriptor: {snapshot.history}.
              Progress is a bounded hint, not durable history or acceptance;
              earlier gaps and unknown intervals remain visible.
            </p>
            <ul>
              {Object.entries(snapshot.counts).map(([name, count]) => (
                <li key={name}>
                  {name}: {count.total} total; {count.sampled} sampled
                </li>
              ))}
            </ul>
            <p>
              Kernel sampled {snapshot.commandCoverage.sampled} of{" "}
              {snapshot.commandCoverage.total} command records; full commands
              are not shown. IDs are matched only within this Kernel
              observation. References use quoted text to preserve exact
              characters.
            </p>
            <p>
              Attempt links are not candidate verdicts. This snapshot does not
              bind a review result to the candidate shown or verify current
              Forgejo state or external effect settlement.
            </p>
            <p>
              The snapshot does not report the specification revision or digest
              under which each attempt ran.
            </p>
            <LineageRecords snapshot={snapshot} />
            <p>
              Detailed intent, effective policy and routing rationale, exact
              workspace host, harness attach, and candidate-bound verification,
              reviewer and iteration evidence are unavailable in this snapshot.
            </p>
          </>
        ) : (
          <p>Checking the Console session before showing evidence.</p>
        )}
      </details>
    </>
  );
}
