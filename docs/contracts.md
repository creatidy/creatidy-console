# Producer Contracts and Evidence

## Local Development Project Profile

The Console-owned `GET /api/project-profile` and `POST /api/project-profile`
operate on one profile in the current Console state directory. They require a
current Console owner session and a loopback listener and origin. Both enforce
the Console Host and cross-site checks; writes require the exact Origin. Reads
do not extend the session or cache the profile in the browser.

The request contains exactly `repository` (canonical Forgejo `owner/name`, not a
URL), `model` (operator-entered Router identifier), and `revision`. Create with
an empty revision; replace only with the exact revision last read. A successful
save returns the committed profile with a new opaque revision. A stale revision
returns `409` without overwriting the current profile; a repeated committed
request conflicts rather than returning a historical receipt. Invalid input is
rejected, and a denied session or topology cannot read or write. If a response
is lost or the session cannot be checked, reopen the editor and read the current
profile before deciding whether to save again. A timeout does not establish that
the write failed. An unchanged revision leaves the earlier outcome unresolved; a
changed revision prevents that earlier request from writing later but does not
identify which request committed. The profile persists in Console's private
state and is included in its ordinary state backup.

A passive session check blocked by a SQLite writer returns `503` with
`session_check_busy`, not an authentication denial. During passive verification
the editor hides its previous execution snapshot and blocks observation and
saves. On contention it drops the snapshot and hides the draft without
discarding it. If a profile save encounters contention before a commit is
attempted, it returns `503` with `project_save_busy`. After successful session
verification the editor offers manual retry with the same draft; it does not
automatically resubmit. A confirmed denial still clears the editor. Other
uncertain save results are reconciled by reopening the editor, not by retrying
the write automatically.

The profile contains no credential fields, network destinations, producer
permissions or execution grants. Saving a model is not checking its availability
or policy, connecting to Forgejo or Router, handing off to Kilo, giving MI
advice, or verifying a run.

### Scoped Kilo Handoff

The operator starts the installed Kilo CLI from a trusted Console checkout. The
launcher reads the current saved revision and checks the local checkout's Git
root and exact canonical Forgejo `origin`; it does not fetch, clone or delegate
a Forgejo credential. This check is a local association, not proof of repository
ownership or a trusted working tree. Kilo uses a disposable home, the one saved
logical model, a single OpenAI-compatible provider and a dedicated inference
client. The launcher requires Console state and its disposable home to be
outside the real checkout. Key configuration also verifies the checkout and
state path before accepting or storing credentials. A Router connection replaced
or cleared while credentials are read is rejected, even at the same origin. A
concurrent project-key replacement or clear likewise invalidates pending input.
Clear leaves only a revision marker in the private file, even if the slot was
already empty. Configure and clear flush the staged credential file before
replacement and sync its containing directory before reporting success. If the
replacement is visible but its persistence could not be confirmed, the launcher
reports uncertainty rather than success. It revalidates the canonical directory
identity and Git's resolved origin at handoff. Git uses a sanitized
configuration scope: no system or user config, checkout-local includes, URL
rewrites, or per-worktree config. It does not use or change global Kilo
configuration or attach to a daemon. The Router remains responsible for model
availability, admission and enforcing the inference-only client grant.

This is one adapter for the project profile, not a property of the saved profile
or of Router observation. Use the direct Linux executable of a qualified
release, not the npm shim:
[Kilo CLI 7.8.40](https://github.com/Kilo-Org/kilocode/releases/tag/v7.8.40) or
[7.8.32](https://github.com/Kilo-Org/kilocode/releases/tag/v7.8.32). Default
discovery checks the direct root-owned executables at `/usr/local/bin/kilo` and
`/usr/bin/kilo` in that order, rejecting symlinks and group- or world-writable
files and parent directories. The optional trusted absolute
`CONSOLE_KILO_BINARY` override still requires the native binary and an
explicitly qualified version. The launcher passes the inference key over a
bounded anonymous descriptor, not in command arguments, process environment or
launch files. Abrupt process termination can leave temporary session data, but
the launch manifest stores no credentials. The local provider plugin uses its
documented
[configuration and chat hooks](https://github.com/Kilo-Org/kilocode/blob/c0b44ac0b63b4c8354db3b36ac0ed19a552ccc56/packages/kilo-docs/pages/automate/extending/plugins.md)
and the bundled OpenAI-compatible provider. Before publishing that provider the
hook discards the instruction list and its provenance: the pinned CLI can import
legacy workspace rules before its project-config guard. The scoped profile
replaces imported grants and only permits Kilo's native `question` tool. A reply
resolves one question, not a permission rule. File reads, search, shell and
editing are disabled across the scoped modes. This tool scope is an adapter
contract, not an operating-system sandbox or a claim about other harnesses. It
does not impose Kilo's fallback output ceiling on a model with no configured
limit. Before each completion it uses the inference key for `GET /v1/models` and
requires the exact ID to be listed as a logical model, not an alias. If Router
advertises reasoning efforts, the operator must provide one explicitly with
`--reasoning-effort VALUE` at launch. The plugin checks it against each
discovery response and forwards it as `reasoning_effort` for the request,
including continuations. It does not choose a default. Discovery and admission
are separate; Router retains the final admission decision. The plugin contacts
the configured loopback Router directly, never follows redirects, and records
only the last eight distinct finish-bearing interactive response IDs and their
bounded request kind on a completed Router stream. Ancillary title requests are
not execution evidence for the interactive turn. Tool calls and their
continuations have distinct IDs. The request kind follows Kilo's current turn,
not an inference from the last serialized message role. An ID is not a receipt
of execution by itself. Neither prompts, replies, nor Kilo session exports are
copied into Console state.

The local authenticated `POST /api/project-execution` takes no input and does
not run inference. On explicit **Check latest launch**, Console uses a separate
observer granted access to that inference client, calling the Router-owned
[`POST /observer/v1/execution`](https://forgejo.creatidy.com/Creatidy/scarcity-router/src/commit/a7e6369e0e41140857ce71a10f287d91fb42a28c/docs/control-surface.md#L219-L246)
for the captured IDs. The browser never supplies a request ID or a Router key.
The response is displayed as a dated snapshot, not a live view. The newest
launch supersedes earlier evidence when it captures its first ID; a failed
startup does not replace a prior snapshot. A changed profile, saved Router
connection generation or key pair invalidates the association. Clearing or
replacing a connection requires reconfiguring the project keys even if the
replacement has the same origin. An unmatched or expired ID is unverified. The
selected model is intent; the executed target is the Router's historical
dispatch observation, not current availability, independent model attestation,
Kernel outcome, or MI advice.

Only one launch can be active per state directory. The launcher and Kilo hold
the same Linux advisory lock, so a concurrent attempt cannot discard pending
evidence from an active session.

Before each new model request, an open Kilo launch checks the saved connection
and credential-file revisions without reading the observer key. A change or
unreadable binding blocks new inference requests; it does not cancel in-flight
requests or revoke grants on Router.

## Current Producer and Browser Boundary

Owner decision 2026-11-08 approves a Console-owned authenticated application
server with durable sessions. It addresses the previously undecided browser
authentication topology, but approval is not implementation, installed consumer
conformance or live access evidence. The older #2 investigation below is a dated
historical receipt, not a blanket assertion that producer contracts remain
absent.

- Router
  [#183](https://forgejo.creatidy.com/Creatidy/scarcity-router/issues/183), at
  inspected `develop` `8fc4f91ff1aa4c52f4738d436fc2ac12d0b8acb1`, provides
  separately scoped revocable observer credentials and
  `GET /observer/v1/snapshot` and `POST /observer/v1/replay`. Cursors are
  opaque; retention gaps and restart require explicit resynchronization. These
  reads do not authorize inference or administration. No direct browser
  credential or Router administrator session substitutes for observer
  authorization.
- Kernel [#57](https://forgejo.creatidy.com/Creatidy/creatidy-kernel/issues/57),
  at `4cb500a6d58d983854ad795a56db0af3c6d902f8`, supplies a trusted-local,
  owner-served descriptor capability, not a browser HTTP API or permission to
  open its active SQLite database.
- MI `e8a6b81546994438038d22fd08fc041c6901d9cd` supplies the offline, read-only
  `mi.operator-working/1` contract, not a daemon or replay service. Foundry
  retains distribution and integration acceptance responsibility, not Console
  login or producer authority.

The first authenticated Router-backed view depends on the Console foundation in
[#31](https://forgejo.creatidy.com/Creatidy/creatidy-console/issues/31).
Consumer fixtures, browser security and installed/live receipts remain distinct;
their completion is not a prerequisite for starting the code that creates them.
The in-progress Router-only consumer uses fixed snapshot/replay paths and an
opaque server-held cursor; it requests a fresh snapshot after replayed changes
and does not claim reconstructed intermediate history. Two separately authorized
isolated installed-Router attempts observed a nonempty synthetic unbound
resource and its Console projection at Router
`8fc4f91ff1aa4c52f4738d436fc2ac12d0b8acb1` and Console
`88eead49216c359b7e224cb183e68aa712889c79`. Neither reached replay, retention
overflow, recovery or revocation. One browser login response could not be read
by the evidence collector; complete browser-response security evidence is
unverified. The temporary run artifacts are unavailable in this checkout, so
those prior observations have not been independently revalidated here. They are
not provider collection, live production data, or packaged Console acceptance.

### Pending Router Acceptance Procedure

This procedure is preparation, not authorization for a new installed test. The
previous two authorized attempts are exhausted; the owner must separately bound
any new target, state-change count, execution time and access before execution.
Use a fresh isolated loopback-only Router and Console, synthetic accounts and
private state, and the pinned producer contract. Supply the observer credential
to Console through its command's standard input, never a URL, argument, browser
store or log. Do not enable an endpoint, worker, provider collection or
inference. One proposed scope is one attempt, at most 264 Router state-changing
operations including setup and revocation, and 15 minutes of execution. This is
a proposal, not permission; stop earlier if event advancement or isolation
cannot be proved.

1. Bootstrap Router and issue an observer-scoped client using the documented
   administrator interface. Register one synthetic `local_app_adapter` resource
   without endpoint or worker binding, then verify its nonempty snapshot through
   `GET /observer/v1/snapshot` and the authenticated Console projection.
2. Preserve the producer-issued cursor. Change the resource's enabled state
   through the supported administrator operation. Replay the original cursor
   using `POST /observer/v1/replay`, verify actual events and advancing sequence
   numbers. Pause producer mutations. Through a separately authorized
   observer-scoped client, capture a producer snapshot and cursor immediately
   before and after one explicit Console refresh. Require unchanged producer
   epoch, sequence, and provenance across the two producer reads and matching
   visible facts in Console. Retain the independent client's cursor privately as
   the baseline for the stable cut. Console's cursor remains opaque and
   server-private; this checks agreement on the observed cut, not cursor
   equality with Console.
3. Leave Console unrefreshed and keep the independent baseline cursor unchanged.
   Alternate genuine enabled-state changes and use a separate verification
   cursor to check that semantic events actually advance; no-op updates and
   timestamp-only changes must not be counted as events. Exceed the producer's
   256-event retained window only within the newly approved limit, without
   changing retention settings or writing its database.
4. Replay the independent baseline and compare the producer-reported reason and
   resync snapshot with a fresh producer snapshot. This establishes retention
   loss for the independent baseline. Separately refresh Console and require its
   explicit gap notice and current facts matching the producer snapshot. This
   tests recovery from Console's own parked observation, not reconstruction of
   missing intermediate history. Revoke Console's observer credential and verify
   denial, clearing, and credential isolation.
5. Check browser login status and authenticated UI separately from response-body
   capture. An ordinary authenticated HTTP client can inspect the login JSON; a
   failed optional browser body capture must be reported separately and must not
   prevent independent replay checks. It is not proof that browser responses are
   credential-free: retain that security cell as unverified until inspected.

The same login-capture symptom was reproduced with synthetic local state: the
application checks the login response status without consuming its body, and
Chrome 157.0.8103.78 with Playwright 1.65.0 did not report that response as
finished to Playwright's body reader. An ordinary HTTP client received the
complete JSON and an authenticated session. The original temporary collector is
unavailable, so this does not prove its exact internal trigger. The browser
regression separately checks unmodified login status/UI and, in another login,
drains a response clone to make body inspection possible. That instrumentation
changes timing; it does not prove unmodified browser body capture or repair the
previous installed receipt.

`tests/router.test.ts` exercises a separate synthetic 256-event fixture,
including no-op changes, replay and expiry. It is not an installed producer
receipt. The Router projection and cursor are process-local, not a persisted
projection cache. Recreating the observer requests a snapshot and explicitly
reports earlier history as unavailable; it does not change producer state. There
is currently no projection-cache schema to migrate. The private `router.json`
connection configuration is not disposable projection data and is not a
cache-loss fixture.

For that bounded scenario, the pinned Router's supported server entry point is
`python -I -m scarcity_router.control_server --host 127.0.0.1 --port <port> --data-dir <private-dir>`;
the same module with `--issue-bootstrap-claim` issues its one-time setup claim.
Submit the claim to `POST /control/bootstrap/admin`, retrieve the administrator
CSRF value from `/admin`, and issue `POST /control/clients` with role
`observer`. Use `POST /control/resources` with this synthetic registration,
leaving endpoint and worker bindings absent:

```json
{
  "registration": {
    "identity": {
      "resource_id": "acceptance-local",
      "channel": "local_app_adapter",
      "provider": "ollama",
      "model": "synthetic-local",
      "entitlement": "unknown"
    },
    "freshness_ttl_seconds": 60
  },
  "enabled": false
}
```

Alternate `POST /control/resources/acceptance-local/enabled` with a JSON
`enabled` boolean, and revoke the client with `DELETE /control/clients/<id>`.
Administrator mutations require the session cookie and `X-Scarcity-CSRF` header;
observer requests require the separate bearer credential. Use a private client
process or pipe to hold credentials and cursors, not shell arguments or retained
logs. This configuration proves only a real Router's synthetic configured state,
not provider health, quota or source discovery.

## Specialist Navigation

| Supported input                                                                                                                                                                                                                                                                              | Destination                                                                                    | Limits                                                                                                                                                                                                                                                                                                              |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Router observer v1; local admin profile, checked against Router [`f23ac356`](https://forgejo.creatidy.com/Creatidy/scarcity-router/src/commit/f23ac3569066e359bc0f7045631436a1eab64a6d/scarcity_router/server_ui.py) (source package 0.1.0)                                                  | `GET /admin` at the same configured literal loopback origin                                    | The owner confirms the installed admin route; the observer response cannot attest its build, administration or stable instance identity. Require an accepted observation, local Console listener/origin and distinct browser hostnames. No management-link probe, request forwarding or browser credential handoff. |
| Supported ordinary Kernel proposal v1 at [`70a86a4c`](https://forgejo.creatidy.com/Creatidy/creatidy-kernel/src/commit/70a86a4c3291342b3bd704b6e588c9dbd4c839e3/src/creatidy_kernel/core/intake.py), with exact canonical Forgejo origin, repository, issue index and eligible full base SHA | Recorded issue and, for a 40-digit SHA, recorded base commit at `https://forgejo.creatidy.com` | No link from raw text or another forge, no URL verification call, no assumption that the objects still exist or are accessible. The served candidate tuple does not bind a Forgejo repository, PR or diff. Session attach and workspace access are unavailable.                                                     |

Router `/admin` reads existing local configuration and counts at the inspected
revision. Login or onboarding may be displayed; Console never submits them. A
cross-site arrival may omit Router's `SameSite=Strict` session cookie, and
Router handles expiry and denial. `/v1/status`, connection tests and generation
tests are not navigation targets. Forgejo and Router links open a top-level tab
without an opener or referrer; there is no proactive fetch of private reference
paths. Forgejo determines authorization and current state after a user opens a
link. The checked-in evidence is source and synthetic Console/browser evidence,
not authorization for a live or remote browser exercise. No producer code was
copied or dependency added.

## Semantic Agreement for Delivered Views

[Console #34](https://forgejo.creatidy.com/Creatidy/creatidy-console/issues/34#issuecomment-23515)
remains the installed evidence at its recorded revisions. It compares Console
with the Router observer HTTP cut, with overlapping Kernel CLI pages/records,
and with Model Intelligence CLI/export at identical inputs. These receipts are
not replaced by the #10 local browser checks.

- **Kernel lineage (#4/#10):** A source-level check ran the unchanged
  [descriptor CLI](https://forgejo.creatidy.com/Creatidy/creatidy-kernel/src/commit/70a86a4c3291342b3bd704b6e588c9dbd4c839e3/src/creatidy_kernel/adapters/served_client.py)
  (`creatidy-kernel-client --fd <fd> snapshot --page 0` and `--page 1`) at
  `70a86a4c3291342b3bd704b6e588c9dbd4c839e3` and the Console transport and
  lineage render at `a21915b8d97e78baf843d05be214039fe1e25867`. Both consumed
  the same two pages from one in-memory Kernel projection over disposable Unix
  socket pairs. The harness allowed only four snapshot reads, with no network,
  producer database, or commands. At the same epoch, sequence `0`, scope
  `synthetic-console10-program`, aggregate revision `17`, and fixed synthetic
  spec revision and policy inputs, the Program spec digest, exact WorkUnit and
  Attempt parent links (including whitespace distinctions and a missing parent),
  decision status and separate pending/historical/unknown applicability,
  candidate head/scope, workspace reference, sampled coverage and oversized
  record omissions agreed. Console does not expose the opaque runtime handle,
  full commands or policy, infer an attempt's spec digest or claim a candidate
  verdict, attachment, or effect. This adds evidence for the rendered bounded
  lineage, not an installed reading of more pages or a command outcome.
- **Router observer:** At `f23ac3569066e359bc0f7045631436a1eab64a6d`, the
  [CLI dispatcher](https://forgejo.creatidy.com/Creatidy/scarcity-router/src/commit/f23ac3569066e359bc0f7045631436a1eab64a6d/scarcity_router/cli.py)
  does not expose the same observer cut. Ordinary status can collect new facts;
  `doctor` is distinct diagnostics. Use the accepted
  [observer HTTP comparison](https://forgejo.creatidy.com/Creatidy/creatidy-console/issues/34#issuecomment-23448)
  rather than treating a later status command as the same observation.
- **MI offline inspector:** Reuse the
  [CLI/export receipt](https://forgejo.creatidy.com/Creatidy/creatidy-console/issues/34#issuecomment-23495)
  for identical evaluation instant, policy, checkpoint and exact file inputs at
  `31a6001dbde987b722c2919cf16949fe2e7c6e5c`. The `/1` compatibility envelopes
  were fixtures, not native exports. Displayed evaluation time is neither
  acquisition time nor proof of freshness or publisher identity.

Compare overlapping facts, not formatting. Keep independent observations and
their timestamps distinct, and mark unsupported or unexposed values as such.

## Historical Integration Risks

These are verified source gaps at the inspected revisions, not newly delivered
Console functionality or a refreshed inventory of current producer delivery. The
current producer and browser boundary above supersedes historical absence claims
wherever the two differ.

| Divergence / consequence                                                                                                                                           | Priority, owner and closure condition                                                                                                                                                                                                                                                                                                                                                                                    |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Kernel offline `task_status`/export opens lifetime-exclusive SQLite; concurrent Console reader can conflict and startup can migrate/rebuild                        | P1 before live reads: [Kernel #57](https://forgejo.creatidy.com/Creatidy/creatidy-kernel/issues/57) + [Console #2](https://forgejo.creatidy.com/Creatidy/creatidy-console/issues/2); close with owner-served authorized view and concurrent conformance, not weaker locking                                                                                                                                              |
| Router `/v1/status` collects capacity every read; tabs/renders must not multiply collection or incidental recovery                                                 | P1 before reads: [Router #183](https://forgejo.creatidy.com/BioMedical-IT/scarcity-router/issues/183) + Console #2; close with documented collection/freshness/cache semantics and bounded read proof                                                                                                                                                                                                                    |
| Router historical source inventory is not live connection; static admin resource views omit derived resources; report generation time is not observation freshness | P2 before resource view: [Router #140](https://forgejo.creatidy.com/BioMedical-IT/scarcity-router/issues/140) + [Console #5](https://forgejo.creatidy.com/Creatidy/creatidy-console/issues/5); close with honest producer facts and display conformance                                                                                                                                                                  |
| No verified delegated Console read/command principal, public replay/history contract or unified correlation across products                                        | P1 design: Kernel #57, Router #183, [MI #16](https://forgejo.creatidy.com/Creatidy/model-intelligence/issues/16), Console #2/#3/#7; close with independently supported owner contracts, not a guessed common schema/proxy                                                                                                                                                                                                |
| At inspected MI revisions, synthetic proof is integrated but no publication/operational feed; projection deltas do not reconstruct causes                          | P2: [MI #16](https://forgejo.creatidy.com/Creatidy/model-intelligence/issues/16) owns the initial operator/export contract upstream of [Console #6](https://forgejo.creatidy.com/Creatidy/creatidy-console/issues/6); contract conformance precedes adapter/UI integration, which still needs actual publication ([MI #13](https://forgejo.creatidy.com/Creatidy/model-intelligence/issues/13)) and integration receipts |

The bootstrap's branch-protection/runner observations are historical, not an
integration risk gate. Console #14 is closed **NOT_REQUIRED / owner-resolved**
under the
[owner decision](https://forgejo.creatidy.com/Creatidy/creatidy-console/issues/14#issuecomment-14723).
Administrative inspection is not a development, integration or operational
delivery prerequisite. See [contribution guidance](../CONTRIBUTING.md) for the
owner/operations boundary and new-explicit-owner-task requirement; YAML/CI still
does not prove infrastructure security. Actual producer/browser gates below
remain required.

## Revision Inventory

**Verified implementation:** inspected source at the following canonical
`develop` SHAs, confirmed through platform metadata/Git transport. Research did
not run sibling tests, live endpoints, provider collectors or inference.
Deployment readiness remains unproved. Source paths below belong to those
revisions; concurrent alignment docs are proposals, not automatically integrated
APIs.

| Producer        | Exact integrated revision                  | Inspected starting points                                                                                                                                                                                                                             |
| --------------- | ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Kernel          | `eb4f4a2956712bfaf39a3271e1523e7f77a91e26` | `AGENTS.md`, `CONTRIBUTING.md`, `SECURITY.md`, `docs/architecture/{target,contracts,delivery}.md`, ADRs, Makefile/CI, `src/creatidy_kernel/adapters/{sqlite_store,task_execution,scarcity_router,codex_runtime,codex_stdio}.py`, core/ports and tests |
| Scarcity Router | `8d9d4b04bcb23fe19ff702b6209fbcb1537cdf1b` | Guidance/security/decision/release docs, Makefile/CI, `docs/{machine-interfaces,execution-surface,control-surface}.md`, `scarcity_router/{control_api,server_ui,source_registry,selection_app}.py` and tests                                          |
| MI              | `fb7299810fdc4612d4e0559465faef571662c6ef` | `AGENTS.md`, `.kilo/rules/validation.md`, README, Makefile, pyproject/lock/license, `src/model_intelligence/{evidence,projection,deltas}.py`, `tests/test_separated_proof.py`                                                                         |

Concurrent alignment:
[Kernel #46 / PR #63](https://forgejo.creatidy.com/Creatidy/creatidy-kernel/pulls/63)
at `a90920ae91cb6807d7c844f803369a0f03f74d0c` is a docs-only proposal;
[Router #173](https://forgejo.creatidy.com/BioMedical-IT/scarcity-router/issues/173)
has ongoing alignment work;
[MI #11 / PR #20](https://forgejo.creatidy.com/Creatidy/model-intelligence/pulls/20)
at `3925e59877d5a3d7d9bda3161796790d470e388e` is docs-only and unmerged at
inspection. No Console capability is inferred from these PRs. MI merged PR #10
advanced the brief's older `6edd31d...` baseline to the current synthetic proof.
Counterpart discovery comments supersede older statements that children were
absent.

## Supported Surfaces Versus Missing Semantics

| Owner / surface                       | Verified source behavior                                                                                                                                         | Console implication / open work                                                                                                                                                                                 |
| ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Kernel internal SQLite store          | WAL, FULL durability, exclusive lifetime connection; typed commands/history and rebuildable projections                                                          | Not browser API or concurrent DB reader; use producer-owned view, never mount/open active DB                                                                                                                    |
| Kernel offline schema-1 task export   | Thin task/attempt/allocation/candidate/acceptance/PR receipt; export opens store                                                                                 | No live freshness/history/cursor/full-cost/command authority; historic PR receipt not current remote state                                                                                                      |
| Kernel runtime port and Codex adapter | start/observe/candidate/cancel/reconcile seams; native restore/interrupt and transient buffered progress                                                         | No generic public progress/permission feed, IDE attach or browser-close persistence proof; current CLI can close transport while running                                                                        |
| Kernel Router adapter                 | Recommendation-only `POST /v1/select`, reference/L0 translation, configured binding checks                                                                       | Not gateway/admission execution; route/call/source identity requires Kernel #52 and Router work                                                                                                                 |
| Router recommendation surface         | Status/select/simulate are separate from inference; status performs fresh collection                                                                             | No per-render/per-tab collection; no inference from a read, but read cost/recovery still matters                                                                                                                |
| Router control/admin                  | Supported state/resources/sources/diagnostics/export, own session/login and CSRF mutations                                                                       | Admin session != inference-client `/v1/**` key != worker credential; no delivered least-privilege Console principal/feed                                                                                        |
| Router UI/browser                     | CSP `frame-ancestors 'none'`, no-store/nosniff/no-referrer; host-only HttpOnly SameSite=Strict cookie, Secure under TLS; no verified cross-origin read allowance | Link top-level `/admin` read pages; cross-site arrival can require login; no iframe, SSO/cookie sharing or arbitrary proxy. Do not auto-trigger connection-test POST: it can do network I/O/update observations |
| Router execution                      | Gateway versus recommendation, exact pin `sr-pin:...`, admission rechecks available authority/state                                                              | Pin not credential/quota reservation or guarantee; preserve requested/resolved/observed and protocol-specific limits                                                                                            |
| MI Python evidence/projection/deltas  | Retained provenance/revision histories, temporal terms, explicit conflicts, endpoint semantic delta; synthetic fixture proof                                     | No public wire artifact/feed/command. `effective_at` does not enforce freshness; `at` not acquisition cutoff; deltas not replay; rights declarations not enforcement                                            |

Kernel history sequence, aggregate revision and specification revision differ:
no-op admission can advance history without changing aggregate revision.
Identical command key/input returns the historical prior receipt, not fresh
state; changed input under that key fails. Current history records lack some
timestamp/session/route/call fields envisioned in ADRs. Console must not derive
them from logs/timestamps or Python names. Router in-memory registry revision
can restart; package/store/execution versions are not canonical Git SHA or a
global cursor. Producers must define restart/identity meaning.

## Consumer Requirements, Not a Shared JSON Schema

Accepted semantic requirements for supported connections:

- Product/source/instance identity, namespaced IDs, schema version and
  capabilities.
- Snapshot revision/observation, producer-defined freshness/validity and
  uncertainty.
- Exact supported task/attempt/harness/route/model-call/MI/candidate references,
  not heuristic joins.
- Per-source resume/dedup, bounded buffering, explicit gaps/resync/retention
  where replay exists.
- Separate durable state, transient progress and diagnostic telemetry; coalesce
  progress without hiding decisions.
- Unconfigured, never connected, empty, unsupported, denied, disconnected and
  stale last-known distinctions.
- Bounded subscription/poll/cache/backoff after verifying read side effects;
  snapshot polling is not lossless history.
- Compatible CLI facts at the same revision/policy; different observation times
  remain visible.

Producer transport details and numeric client limits require producer evidence.
The accepted Console session boundary is described above. No global event
ordering, shared database, common ontology service or hidden producer shell/API
is selected.

## MI Producer-First Contract Decision

**Accepted owner decision, 2026-10-08:**
[Console #6 dependency decision](https://forgejo.creatidy.com/Creatidy/creatidy-console/issues/6#issuecomment-15766).
MI, as producer, owns and publishes the initial versioned operator/export
contract under
[MI #16](https://forgejo.creatidy.com/Creatidy/model-intelligence/issues/16).
Console, as consumer, defines requirements and validates/adopts that contract.
MI #16 is upstream of Console #6; it does not require Console #6 to finish
first. The semantic requirements above and in #6 remain consumer input, not
approved wire fields or a competing Console-owned MI schema.

Separate the two acceptance levels:

- **Contract-level conformance:** offline, version-pinned portable fixtures may
  validate the published MI-owned contract against consumer requirements without
  a working Console adapter/UI. Identify the contract version, fixture
  provenance, evidence set/revision and receipt limits. Cover exact
  snapshot/acquisition-cut identity, provenance/rights, temporal
  validity/conflicts, CLI/export parity, unsupported versions and explicit
  history/gap semantics as applicable. Endpoint deltas do not become causal
  replay. This is portable contract conformance, not an exercised Console
  implementation or live/browser/installed acceptance.
- **Console adapter/UI integration:** adopt a supported MI contract and prove
  the actual consumer behavior. Preserve #3 projection infrastructure, the
  supported read/auth boundary inventoried by #2, #10 accessible views/semantic
  agreement and #12 browser/security and separately authorized installed
  acceptance. MI publication/distribution (#13/#18) and Router #176/Kernel #55
  remain applicable gates for the referenced, composed and operational
  integration. Completed downstream components are not prerequisites merely to
  define or validate the initial MI contract.

Console offers explicitly selected, bounded offline file inspection of a subset
of `mi.operator-working/1` at MI revision
`c65df369f674b82347a2e08a27d5315d935ac1a4`. The nonempty inspector checks the
full supported envelope, exact artifact bytes and an operator-supplied separate
version/schema/digest; it can compare two separately selected files without
claiming earlier history. Different payload schemas require explicit resync;
each supported version is still independently inspectable. The implementation
uses a narrower timestamp, time zone, integer and 256 KiB input policy than the
producer, and rejects unsupported valid encodings. It neither activates
publications nor treats the supplied reference as authenticated publisher
identity. Source ownership, freshness, rights and projected facts remain
untrusted producer claims. It does not claim full portable receiver conformance,
preserve cut history, or connect to MI. The empty-file inspector also
distinguishes a file's reported invalid and unsupported publication states from
malformed input. A failed later inspection keeps the prior file explicitly
last-known only while the Console session remains valid; it does not accept a
new cut or reconstruct missing history.

A missing or incompatible field must produce a concrete Console consumer
requirement: affected behavior, evidence/negative case and expected semantics.
Request a versioned producer change from MI and validate the supported revised
contract; never silently reinterpret fields or manufacture absent identity,
freshness, history or authority. Unsupported security-critical semantics still
fail closed; code licensing, data rights and service permissions remain
separate.

The #2 design inventory below and its exact revision evidence are preserved as
historical receipts, not refreshed claims about current MI delivery. This
decision adds ownership and sequencing, not implementation evidence. Reinspect
current producer contracts before adoption. No #6 implementation, BFF, browser
topology, live/private access or weaker security is authorized by this
correction.

## Command Inventory Gate

The following is a pre-write inventory for
[Console #7](https://forgejo.creatidy.com/Creatidy/creatidy-console/issues/7),
not evidence of operational Console command delivery. The owner decision and
delivery conditions are recorded below. Inspected producer revisions are Kernel
`597fe1b4ee7c71c2ee847507921b06c1cf4c0eb7`, Router
`7090a4337e0cdbde30810dfc5319f63b6ba322c8`, and MI
`e8a6b81546994438038d22fd08fc041c6901d9cd`. These source observations do not
prove installed Console integration, a live effect or production readiness.

| Contemplated action                      | Owning service / required evidence                                                     | Current disposition                                                          |
| ---------------------------------------- | -------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| Task scope/approval, pause/resume/cancel | Kernel owner capability, principal/grant, exact subject/revision and runtime semantics | Unavailable in Console; a local descriptor is not a browser command contract |
| Resource/policy/source administration    | Router admin authority, CSRF, exact owner semantics/audit                              | Existing Router UI only; no Console credentials/configuration clone          |
| Knowledge/source action                  | MI actual authorized command, artifact/revision and error/reconciliation               | MI's offline operator contract has no effectful commands                     |
| Notification dismissal/preferences       | Console presentation-only state                                                        | Future Console-owned behavior, never source acknowledgement/approval         |

### Kernel Local Owner Capability

The
[producer contract](https://forgejo.creatidy.com/Creatidy/creatidy-kernel/src/commit/597fe1b4ee7c71c2ee847507921b06c1cf4c0eb7/docs/architecture/contracts.md#local-owner-served-contract)
and
[owner channel implementation](https://forgejo.creatidy.com/Creatidy/creatidy-kernel/src/commit/597fe1b4ee7c71c2ee847507921b06c1cf4c0eb7/src/creatidy_kernel/adapters/served_local.py)
describe a trusted host which binds an owner capability to its own Program and
passes a preconnected descriptor to a local client. The host services the
channel on the owning thread; Console must not open the active Kernel database.
The contract does not establish that a host supplies this capability to Console,
nor does it provide browser authentication, remote admission or a network
bridge. A Console login alone is not a Kernel grant.

| Producer-local action | Host-bound subject and request                                                                                  | Recorded response and limit                                                                                             |
| --------------------- | --------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `approve`             | Bound proposal and policy; command ID, expected Program revision, decision ID and expiry; `-1` means no Program | `approved` with decision, spec digest and expiry; historical receipt, not renewed permission                            |
| `start-managed`       | Bound approval, handoff and managed target; command ID and current revision; Attempt must be prepared           | `accepted`, settlement `unknown`; not a general start or resume                                                         |
| `stop`                | Bound original approval and, where present, one managed target; command ID, current revision and reason         | `accepted`; settlement `unknown` or `bound-managed-target-settled`, limited to that target, not every effect/descendant |
| `reconcile`           | Bound control and handoff; command ID, current revision, exact subject digest and evidence                      | `recorded`; specific resource reconciliation, not a universal receipt lookup or guaranteed resolution                   |

Each row describes producer-local behavior, **not an enabled Console action**.
Worker `claim`, `context`, `start`, `quiesce`, `renew`, `submit` and `report`
use a separate worker capability; a browser owner must not acquire that scope by
implication. Cooperative quiescence is not managed-process settlement. Pause,
resume and general cancellation cannot be inferred from these action names.

For a new intent Kernel checks the caller-observed Program revision. Exact
repetition of a command ID and input can return its original validated receipt
as historical evidence; a changed input under the same ID is refused. An intent
without its outcome receipt is `unknown`, not permission to repeat the effect. A
timeout after dispatch is likewise not proof of failure. A known exact command
may be queried through the producer's existing replay semantics only when its
original bound capability and inputs remain available; do not equate that with
an automatic retry or a general reconciliation endpoint. Snapshot command
history is sampled, with explicit coverage, not a complete audit log.

### Other Producers and Delivery Boundary

Router's
[observer contract](https://forgejo.creatidy.com/Creatidy/scarcity-router/src/commit/7090a4337e0cdbde30810dfc5319f63b6ba322c8/docs/control-surface.md)
permits snapshot and replay reads only; replay POST is not an effectful command.
Its observer, administrator, inference and worker identities are separate. The
existing Router administrator surface retains its own authority; an observer
credential must not be used or promoted for administration. MI's
[offline operator contract](https://forgejo.creatidy.com/Creatidy/model-intelligence/src/commit/e8a6b81546994438038d22fd08fc041c6901d9cd/OPERATOR_CONTRACT.md)
declares an empty effectful-command inventory and no service or authentication
contract. Presentation-only notification dismissal is not producer approval.

The historical producer-local contracts above did not establish a supported
Console-to-Kernel command capability. A consumer requires host provisioning and
caller-admission, revocation, origin/exposure and secret-safe security controls,
with exact subject/revision and separately scoped authority. Do not introduce an
unscoped Kernel forwarding bridge, active-database access, shell fallback or
producer permission bypass to fill that gap. Existing Console sessions
authenticate Console users, not their authority over any producer.

The owner decision of 2026-11-09 selects the existing authenticated Console
backend as the intended browser-facing boundary for Kernel owner commands. It
supersedes the earlier blanket prohibition on that Console boundary, not the
requirements for independently provisioned Kernel authority or an accepted local
capability contract. No Kernel HTTP API, second web server or separate
authentication system is approved. Consumer design and deterministic synthetic
tests may proceed against a proposed producer contract, but real command
delivery must remain unavailable until the Kernel capability and installed
compatibility are verified. A Console session is never itself a Kernel grant.
[Kernel #124](https://forgejo.creatidy.com/Creatidy/creatidy-kernel/issues/124)
delivered a Linux trusted-supervisor launch contract at Kernel merge
`407f1be3195d3c698ac1f5e7c57e65e215d0c88a`: the host launches a child backend
with a bound, inherited Unix stream descriptor and a versioned greeting. It is
not attachment to an already-running backend. Configured producer and recipient
labels check pairing, not cryptographic or durable producer identity; trust
depends on the supervisor and protected descriptor inheritance. Channel closure
does not itself cancel work or prove settlement. See the
[merged producer contract](https://forgejo.creatidy.com/Creatidy/creatidy-kernel/src/commit/407f1be3195d3c698ac1f5e7c57e65e215d0c88a/docs/architecture/contracts.md).
This delivery is not installed Console conformance or live integration evidence.
The earlier Linux supervisor-launched Console delivery provided authenticated
proposal inspection without submissions. The scoped approval and historical
recovery behavior now supported by Console is described below.

The optional Linux supervisor-launched Console backend validates and retains the
descriptor and greeting for authenticated proposal and snapshot inspection. The
default has no capability. Labels do not verify producer identity. A
valid-looking receipt shape is not evidence of an authenticated producer or an
observed effect.

The bounded snapshot view uses Kernel version-1 snapshot and progress frames at
source revision `1bcb052e527933b7b2f419ac76017f2d20e88a1e`, specifically
`ports/served.py` and `adapters/served_local.py`. Work units, attempts,
decisions and correlation references retain producer facts; they are not a
cross-product join or an owner-action queue. Opaque runtime handles are not
displayed and do not establish effect settlement. Each request samples at most
eight pages with explicit collection and command coverage. An initial or
selected page returns busy rather than waiting for a contended descriptor. An
already admitted exchange remains bounded by the descriptor contract even if its
HTTP requester leaves. Slow reads stop at complete frame boundaries and continue
from the first unsampled page; a stalled in-flight frame still closes the
descriptor. Navigation retains the observed epoch and sequence and requires
resynchronization when that position changes. Oversized records are explicitly
omitted. Progress state is process-local: gaps and unknown intervals remain
visible and a new snapshot does not restore missing history. A limit-truncated
batch behind a matching cut leaves continuity unknown without invalidating the
sampled page. These synthetic checks are not installed/live Kernel conformance
or verified producer identity.

One isolated source-checkout exercise used 512 synthetic work units and 300
test-injected progress hints against that Kernel revision. Console retained 64
work units per bounded window, detected a stale page and reported a gap; a
separate two-work-unit retention-overflow case also reported a gap without
changing the synthetic producer's durable history. On a one-CPU, 256 MiB
network-disabled container, those single runs took 518 ms and 14 ms
respectively; the observed Node heap deltas were approximately 1.52 MB and 5 KB,
not peak memory. These measurements are not performance guarantees, real
owner-decision evidence, an installed artifact receipt, or the required real
Router exercise.

Kernel
[PR #130](https://forgejo.creatidy.com/Creatidy/creatidy-kernel/pulls/130) was
merged at `86a2af119bb38f71c071cb28af3d2db954de3316`. Its owner channel serves
canonical proposal bytes in digest-bound chunks and requires the reviewed
proposal digest in `approve`. The local synthetic codec validates contiguous
chunks, scope, supported v1 shape, complete length and SHA-256 over the original
bytes, with a 4 MiB Console aggregate bound. Larger proposals are unavailable,
not truncated or approvable. The original text is untrusted data; a matching
digest alone grants no authority. Approval receipts are historical and may have
an effective expiry earlier than requested. These fixture-level checks neither
prove the identity or version of a running producer nor enable live commands.
The local transport has synthetic Unix-socket tests. The initial application
delivery exposed the complete verified original text, scope and digest through
its authenticated, no-store endpoint; concurrent reads shared an in-flight
request. Disconnect, refusal, malformed data and oversize responses fail closed.
That earlier delivery did not establish an actual producer connection or
installed provenance.

The reviewed proposal does not itself contain the full host-bound owner policy,
authority envelope, budgets or execution and verification context that Kernel
uses to construct its resulting ProgramSpec. Its digest therefore does not
establish that those effective authority consequences were reviewed. Console
does not present proposer declarations as effective host policy. Effective host
policy is unknown in this read-only view; it is not an approval. Real mutation
requires separate owner authorization and its applicable security and evidence
gates. The requested expiry is an upper bound, not a guaranteed effective
deadline.

Kernel
[PR #132](https://forgejo.creatidy.com/Creatidy/creatidy-kernel/pulls/132) adds
a separately digest-bound approval scope containing the producer's policy,
verification and execution inputs as well as the proposal. Console can inspect a
supported version-1 scope as complete untrusted text after checking the scope
and embedded proposal digests; unsupported or oversized approval scope data does
not disable the other supported reads. The execution profile reference is
accepted only when the profile has a canonically reproducible encoding, because
the producer may hash other original encodings that its scope does not expose.
An otherwise valid scope whose reference does not match the canonical candidate
cannot authorize approval; ordinary proposal and supported disposition reads
remain available. Invalid bindings or verified integrity failures still close
the channel. The host's label does not prove producer identity, and the
displayed scope is not itself a grant.

The development admission path accepts only a reviewed approval with exact
scope, proposal, revision and requested expiry. It records the original input,
producer/recipient pairing and an unknown outcome before a possible send. It
preserves unresolved records across restart and bounds storage by aging out
resolved records. Unpaired legacy unknowns continue to block their scope and are
never attributed to a new connection. In one Console state directory the
supervisor uses a stable producer label for each journal lineage; changing
recipients does not bypass an unresolved command for that producer and Program.
The optional supervisor-launched backend exposes this scoped approval path only
with the inherited owner capability and a validated v2 operation declaration
containing approval support; a validated v1 greeting remains read-only. A v2
descriptor without a proposal or approval binding is not probed for unsupported
operations. Qualified proposal v2/v3 and qualified fields in a v1 approval scope
are not supported by Console; a recognized unsupported payload grants no approve
action.

The
[Kernel recovery contract at `7910acde`](https://forgejo.creatidy.com/Creatidy/creatidy-kernel/src/commit/7910acde72541ee111911486b9579bc4bcd711f7/docs/architecture/contracts.md#approval-disposition-recovery)
allows explicit read-only recovery even on history-only replacement descriptors.
Only opted-in original commands retain the actor assertion from the exact
reviewed approval scope. The replacement must declare the read, match the
original producer, recipient and Program, and verify the original Program and
actor assertions and immutable request. Only the trusted supervisor establishes
custody of the authoritative original journal and attests it by opting in;
labels, paths and snapshot epochs do not establish continuity. A historical
receipt is not a current grant or physical settlement. An exact v2
stale-revision refusal releases the uncertainty block without permitting a
retry; intent without receipt, unknown or failed lookup never does. Without
opted-in recovery, the existing exact receipt check remains restricted to the
original channel after it reported an existing intent. Validated outcomes that
cannot be persisted are retained for local persistence retry while Console is
running. Synthetic evidence does not establish deployment or live authority.

Each real command additionally requires idempotency/input/reconciliation, audit
receipt and negative tests for denial, expiration, stale subject, multiple
clients and timeout-after-acceptance. Receipt != observed effect. No blind
retries, shell equivalent, unsupported pause or UI-only authorization.
Registered consumer work:
[Console #7](https://forgejo.creatidy.com/Creatidy/creatidy-console/issues/7).

## Console #2 Read/Auth Design Exit

**Conclusive missing-contract exit, 2026-10-05:** no authenticated live Console
read topology can be approved from the inspected implementations. This completes
the bounded inventory, not the live-read gate. Direct browser fetch, a thin
session boundary and offline artifact import are alternatives awaiting owning
contracts, not selected implementations. No client, listener, proxy, credentials
or producer database access is introduced. The scaffold remains unconfigured.

The following current canonical `develop` objects were available locally and
inspected as committed source, not sibling working-tree changes. The earlier
revision inventory remains the bootstrap receipt. Source/tests were read only;
no producer tests, live service/browser requests, collectors or inference ran.

| Producer | Current exact revision                     | Read surface and version                                                                                                                                                                                            | Authority and availability                                                                                                                                                                                           |
| -------- | ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Kernel   | `e5f30c9cef89e9991c12cae924093cf95d87d75b` | Offline task export schema `1`; store schema `2` and fact codec `1` are separate. No public instance/capability/snapshot envelope.                                                                                  | Export/status open the lifetime-exclusive store and can migrate/rebuild at startup. No served Console principal or browser API. Unavailable for concurrent Console reads.                                            |
| Router   | `6c337a400b4cdc28ded543d2ae8ccf3749d79cb7` | Composed `/v1/status`: machine envelope `1`, capacity snapshot `3`, eligibility `1`. `/healthz` is cheap liveness only. Administrator state exposes package/store/execution versions, not stable instance identity. | Composed status requires an inference-client key; control reads require administrator session. Neither is read-only Console delegation. Separate unauthenticated loopback status is not an authenticated substitute. |
| MI       | `013cbb43e11d7f698d359db5a456d26d8075e34e` | In-process evidence/projection/delta proof; package `0.1.0` is not a wire schema or snapshot revision.                                                                                                              | No published read artifact/API, operational CLI, capability handshake or delegated consumer auth. An in-memory Python value is not a browser contract.                                                               |

Exact source anchors at those revisions:

- Kernel `src/creatidy_kernel/adapters/task_execution.py:1121-1193`:
  export/status fields and store opening; `sqlite_store.py:211-232,1087-1156`:
  startup and exclusive ownership; `core/authority.py:17-97` and
  `adapters/fake_authority.py:29-60`: synthetic grant checks, not deployed
  login.
- Router `scarcity_router/control_api.py:837-871,959-1095,1535-1577`:
  status/client and control/admin separation, static-only resource list;
  `status.py:170-183`: sequential fresh collection;
  `execution_sources.py:602-643`: inventory presence is not transport liveness.
  Registry revision restarts at zero (`resource_state.py:1709-1724`), not a
  durable public cursor.
- MI `README.md:30-60,74`, `ARCHITECTURE.md:85-93` and
  `src/model_intelligence/evidence.py:23-45,317-353`: no operational export,
  provenance/freshness and supplied-evidence evaluation. `projection.py:47-60`
  does not enforce freshness; `deltas.py:9-63` is not a replay feed.

### Read Cost and Browser Reuse

Router status is explicitly uncached and invokes fresh sequential collectors
(`docs/machine-interfaces.md:152-158`). OpenAI acquisition can launch the
official Codex process and perform one bounded account-refresh recovery after
protocol error; Z.ai acquisition can make a quota-network request. These reads
do not dispatch inference, but are not inert. Acquisition timeouts/output caps
are not a published hard HTTP deadline, browser poll interval or cross-tab cache
policy. Never invoke status per render/tab or connection-test POST
automatically. Resource freshness TTL/poll policy belongs to execution-resource
observations and cannot be transplanted into a Console status cache.

Kernel export is not safe parallel observation; doctor/preflight can probe
Codex, request Router selection or inspect Forge state and is not a refresh
substitute. MI proof computes only supplied in-memory evidence but publishes no
measured read/size bound or polling contract. No numeric Console TTL,
refresh/backoff schedule or global revision is justified by these
implementations.

Reuse existing Router administration by top-level navigation with its own login.
Its host-only HttpOnly SameSite=Strict cookie, TLS-dependent Secure flag,
session expiry/revocation, mutation CSRF and framing prohibition are implemented
(`control_api.py:609-628,759-835`, `server_store.py:435-478`). They do not
provide Console delegation. Exact Host validation applies to loopback binds; no
browser Origin allowlist/CORS contract is established by the inspected handlers.
Absence of CORS is not proof that a hostile page cannot trigger a collection.
Native Router remote access rejects URL credentials/path/query/fragment and
redirects (`remote.py:163-202,295-361`); these are useful requirements, not
tested browser onboarding. Never copy administrator cookies, inference keys or
worker credentials into Console. A same-origin boundary cannot manufacture
missing least-privilege authority or correct producer facts.

All three inspected public code licenses are Apache-2.0, corroborated by their
committed `LICENSE` and package metadata. No implementation source is copied or
new package adopted. MI data redistribution and provider service rights remain
separate from code permission. Reinspect exact producer revisions/contracts and
their negative tests before adopting any client/session primitive.

### Remaining Owning Contracts

| Owner / registered work | Exact evidence required to reopen the live-read gate                                                                                                                                                                                                                                                                                                                                                      |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Kernel #57              | Owner-served authorized snapshot instead of active DB/export access; producer-instance/schema/capability identity; observation/validity/read bounds; delegated read principal and expiry/revocation; browser Origin/Host/redirect policy; gap/resync and peer-failure semantics.                                                                                                                          |
| Router #183             | Least-privilege consumer read scope and data filtering, separate from execution/admin keys; stable restart/instance/revision identity; supported browser topology; coalesced bounded collection/cache/stale/backoff/recovery contract; snapshot/reconnect conformance.                                                                                                                                    |
| Router #140 / #183      | Complete derived-resource visibility and truthful inventory-versus-transport liveness, counters and observation freshness. #140 is currently open with `wontfix`; its historic requests are not delivery evidence or permission to restart it. #183 remains open; no Console-owned substitute is authorized.                                                                                              |
| MI #13 / #16            | Actual immutable published artifact/read surface, schema and frozen evidence reference, completeness/integrity/rollback and rights; public status/freshness/unknown/conflict semantics, delegated read/security and read bounds; cursor/retention/gaps if replay is supported.                                                                                                                            |
| Console #2 / #12, owner | Only after the above evidence, settle authenticated local browser topology and conformance; authorize a separately bounded installed read receipt. Direct access requires supported delegation/origin behavior. A thin boundary additionally requires justified fixed upstreams/routes, credential custody, DNS/redirect/response/time limits and threat evidence. Neither is approved by this inventory. |

The producer issues and their current comments were inspected. Open/closed
disposition alone never proves a contract. This missing-contract exit does not
ask the owner to choose speculative transport now or enlarge external scope.
Downstream #3/#7/#8/#10/#11/#12/#13 retain their actual read/auth prerequisites;
closing this design inventory cannot satisfy those live gates by itself.

### Negative Acceptance and Evidence Limits

Connection states must retain independent meanings: unconfigured means no
operator connection; never connected means configured without an accepted
receipt; unsupported means incompatible schema/capability; denied means explicit
authorization failure; disconnected means transport failure, not denial; stale
last-known needs producer-defined observation/validity. Empty authorized data is
not failure. Currently no configured live connection exists, so Console cannot
claim any of these states was exercised against a producer.

| Required negative case            | Owning conformance and fail-closed expectation                                                                                              | Current evidence                                                                                                                                 |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| Version/capability mismatch       | Reject unsupported authority/security fields before accepting data or sending credentials; retain peers.                                    | Kernel native version tests and MI lineage checks exist, but no Console handshake test is executable without a contract.                         |
| Revoked/expired read scope        | Producer denies access; consumer stops refresh and purges private cache under the agreed contract. Never reuse an admin/execution identity. | Kernel fake-authority expiry/revocation and Router client/session revocation test definitions inspected; no delegated browser scope/cache proof. |
| Hostile Origin/Host               | Reject untrusted browser access, including collector-triggering requests, and test CSRF/rebinding under the selected topology.              | Router loopback Host tests inspected; not an Origin/CORS or browser threat receipt. Kernel/MI have no incoming browser read surface.             |
| Restricted redirect               | Never forward credentials to a changed upstream; bounded failure preserves independent peers.                                               | Router native remote/Z.ai redirect rejection definitions inspected; not browser onboarding conformance.                                          |
| Absent producer / one failed peer | Preserve other accepted snapshots; show unavailable/unknown or explicitly stale last-known without manufacturing freshness.                 | Router provider-failure normalization and Kernel unknown runtime observations inspected; no cross-product installed receipt.                     |

Relevant inspected definitions: Kernel `tests/test_fake_authority.py:51-124`,
`tests/test_codex_stdio.py:57-115` and `tests/test_sqlite_store.py:458-473`;
Router `tests/test_control_api.py:112-198,297-304`,
`tests/test_server_store.py:159-194`, `tests/test_gateway_server.py:535-556`,
`tests/test_status.py:118-171`, `tests/test_zai_acquisition.py:653-758`; MI
`tests/test_separated_proof.py:439-459,505-574`. These are synthetic/native
source evidence, not newly executed tests or browser security approval. The five
browser cases above remain unavailable pending the owning contracts; do not
implement a guessed fixture schema merely to report them passing. Repository
checks can validate this documentation/scaffold, not discharge live acceptance.

## Conformance and Rights

### Current Offline Evidence

Console #12 develops acceptance alongside the features it covers. The current
checkout's synthetic tests exercise the Router observer's configured, replay,
gap, denied, disconnected and unsupported states in `tests/router.test.ts`, and
local session and browser behavior in `tests/server.test.ts` and
`tests/browser.test.mjs`. The browser scenario checks keyboard reachability and
activation of Router refresh, records every request to the synthetic Router
origin, and limits observer operations to the fixed snapshot/replay methods and
paths while accounting separately for the expected administrator navigation,
login and favicon requests. Its synthetic server and credentials are test-only;
this is not an installed Router or a producer-derived conformance fixture.

These checks do not establish an assistive-technology or browser matrix,
producer CLI parity, actual command effects, cross-product peer isolation, or
installed/live acceptance. The browser test is skipped when its configured
Chrome executable is unavailable. The separately authorized Router-only receipt
in Console #3 covers an empty observation, not the remaining nonempty and
retention-gap acceptance. A local build or CI result does not fill those cells.

Contract-level MI conformance may use offline, version-pinned portable fixtures
before Console adapter/UI integration, without completed projections or browser
authentication. It validates the MI-owned contract, not an invented Console
schema, and does not discharge the downstream integration gates above.
Version-pinned synthetic fixtures and actual consumer negative tests precede
authorized installed read receipts; mutation and inference require separate
authority/budgets. Never promote fixtures/unmerged PRs/HTTP200 to live
readiness. Cache/schema/settings migrations preserve source meaning; unsupported
security-critical fields fail closed. Private task metadata is sensitive even
without source code. MI code license, source data redistribution and provider
service terms are independent constraints. The complete registered conformance
scope is
[Console #12](https://forgejo.creatidy.com/Creatidy/creatidy-console/issues/12).
