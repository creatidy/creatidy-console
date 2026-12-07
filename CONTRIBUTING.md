# Contributing

## Canonical Workflow

Forgejo is canonical for source, issues, branches, PRs, review and development
CI: <https://forgejo.creatidy.com/Creatidy/creatidy-console>. GitHub is an
automatic one-way public mirror; its issues/wiki are disabled, and it does not
host a second PR/CI development workflow. Source guidance stays host-neutral so
Forgejo issue/PR creation is not accidentally blocked by a mirror-only template.

`develop` is the integration/default branch. Standalone implementation requires
one explicit owner-selected issue; use one focused branch and one PR targeting
`develop`. Only an explicit owner `/loop` invocation delegates autonomous
selection and approved PR merge/verified acceptance/issue closure under
[the loop command](.kilo/command/loop.md). The primary invocation is the sole
orchestrator. No second service, scheduler, daemon or external controller
exists.

Use one primary implementation checkout with one mutator at a time. Temporary
worktree/checkout or ephemeral container isolation is permitted for bounded
technical remediation under
[the shared contract](.kilo/rules/30-implementation-discipline.md). Preserve
unrelated changes/history; never stash/reset owner work or guess
branch-divergence reconciliation. Merge only through the supported canonical
Forgejo PR operation under explicit `/loop`; never push directly to `develop`.
Do not touch `main`, promote, tag, release, publish or deploy. This development
workflow never uses Scarcity Router for model selection, execution,
orchestration, telemetry or operation and cannot mutate another repository.

Commands: `/implement-issue <number|URL|unambiguous title>`,
`/review-pr <PR number|URL>`, `/finish-pr <PR number|URL>` and `/loop`.
Standalone `/review-pr` is read-only and `/finish-pr` never merges. Only
explicit `/loop` refreshes all canonical open issues each cycle, excludes exact
case-insensitive invalid/wontfix/duplicate labels, verifies explicit gates and
orders by explicit priority/required ordering/oldest registration/issue-number
ties. Issues, not open PRs or local notes, are planning authority. A selected
issue receiving an exclusion label before merge returns safely to SELECT
nonterminally, without merge or completed closure. Genuine owner decisions stop
the entire loop.

New behavior must respect [product boundaries](docs/product.md), current
[producer evidence](docs/contracts.md), [security](SECURITY.md) and
[reuse-first decisions](docs/decisions.md). Public product dependencies are
allowed; private deployments/credentials are not installation prerequisites.
Documentation, issues and review records are English. Synthetic fixtures must be
clearly labeled and never wired into normal operational views.

## Runnable Commands

The authenticated application server is tracked in
[#31](https://forgejo.creatidy.com/Creatidy/creatidy-console/issues/31). The
current implementation is not proof of external security or installed producer
acceptance.

Use Node `24.19.0` and npm `11.17.0` as declared in runtime/package
configuration. Dependencies are exact-version locked; `make install` uses
`npm ci`, not an unreviewed upgrade or unlocked install. No provider credentials
are needed. The security test suite also requires the `openssl` executable to
generate a temporary synthetic certificate; no certificate authority setup or
external service is required. The browser acceptance test uses
`/usr/bin/google-chrome` when present; if absent it is reported as skipped. It
uses sandboxed headless Chrome, a temporary profile and synthetic local state,
not external accounts. An installed browser that cannot run with its sandbox
causes the test to fail. It builds and runs from a checkout with prepared locked
dependencies; it is not a packaged installation or producer-integration receipt.

| Command          | Actual purpose                                                       |
| ---------------- | -------------------------------------------------------------------- |
| `make help`      | Show supported developer commands                                    |
| `make install`   | Install lockfile-exact development dependencies                      |
| `make dev`       | Loopback Vite development server; no authenticated API on its own    |
| `make preview`   | Loopback inspection of built `dist` on port 4173                     |
| `make test`      | Deterministic server, UI, tooling and workflow contract tests        |
| `make build`     | Local static artifact with project/runtime dependency license texts  |
| `make check`     | Authoritative local/CI gate, including temporary artifact validation |
| `make bootstrap` | Issue short-lived local first-owner authority                        |
| `make start`     | Serve the built UI and authenticated API from one origin             |

## Local Installation Outside a Checkout

Use a pinned Console **source archive** with `package-lock.json`, `.npmrc`,
`LICENSE` and `NOTICE`. This is a build-on-install procedure: the archive ships
no Node runtime, `node_modules`, native binaries, credentials, or built browser
bundle. Use the public npm registry and the locked `npm ci` under `make install`
with lifecycle scripts disabled. It checks tarballs against the lockfile
integrity values. The platform Argon2 binary is obtained directly from npm, not
redistributed by Console. Leave dependency notices in place; `make build` puts
the project license, NOTICE and bundled browser dependency licenses in `dist`.
Do not redistribute the assembled tree, native dependencies or Node as a release
on the strength of this procedure. The tested baseline is Linux x86-64 (WSL2),
Node 24.19.0, npm 11.17.0 and Chrome 158.0.8127.36 on the same trusted host.
This does not establish other platforms, browsers, or native Kernel support.

On a trusted source machine, choose a full, verified canonical commit and export
it from a trusted checkout. The example assumes an unused archive filename;
retain the exact commit and archive checksum in the installation record.

```sh
git archive --format=tar --output=console-source.tar "$REVISION"
sha256sum console-source.tar > console-source.tar.sha256
```

On the target, verify the digest against the trusted export record before
extraction. A digest identifies bytes; it does not independently authenticate an
unknown publisher. Use a clean trusted shell and the pinned toolchain. Create an
empty owner-controlled directory for the revision, outside any checkout, and
keep the state directory separate. These commands assume the two archive files
are in the current directory and `REVISION` is the verified full commit:

```sh
umask 077
APP="$HOME/.local/opt/creatidy-console/$REVISION"
sha256sum --check console-source.tar.sha256 &&
  mkdir -p -- "${APP%/*}" && mkdir -- "$APP" &&
  tar -xf console-source.tar -C "$APP" &&
  (cd "$APP" && npm_config_registry=https://registry.npmjs.org make install && make build)
```

Stop on any failure. Do not start an incompletely prepared directory. Record the
absolute app path, absolute state path, bind address and exact browser origin
together as the **active installation settings**. For a new install this is the
prepared `APP`, state at `$HOME/.local/share/creatidy-console`, bind at
`127.0.0.1` and origin `http://localhost:4173`.

For initial setup, every restart (including after reboot), update and rollback,
set `APP` to the recorded app path in a clean shell and export the recorded
`CONSOLE_STATE_DIR`, `CONSOLE_BIND_HOST` and `CONSOLE_ORIGIN`. Do not inherit a
custom static directory, Kernel launch settings, Node preloads or custom
native-library paths. Run `make bootstrap` from the active app directory only
for first owner setup, with those same variables set. For every start use:

```sh
(cd "${APP:?set the active app path}" &&
  CONSOLE_STATE_DIR="${CONSOLE_STATE_DIR:?export the active state path}" \
  CONSOLE_BIND_HOST="${CONSOLE_BIND_HOST:?export the active loopback bind}" \
  CONSOLE_ORIGIN="${CONSOLE_ORIGIN:?export the exact active origin}" \
  make start)
```

Open the exact recorded origin on the same machine, complete owner setup on the
first run and sign in. Stop the foreground server before switching builds. Set
up observation in the Router panel as described below; no Kernel addon,
descriptor, MI service or MI file is required. Router credentials come from
Router's scoped observer administration, never from Console setup. In a shared
browser profile, use different hostnames for Console and Router administration,
even if the optional administration link is disabled. For example, use
`localhost` for Console and `127.0.0.1` for Router administration when Router
supports that address. Different ports do not isolate cookies. Keep both
listeners on loopback and use each application's configured origin. Loopback
HTTP requires a trusted host and is not confidential from untrusted local users
or processes. No proxies, LAN exposure, remote clients or publication are
covered; do not use `make preview` to run the installed app.

### Update and Rollback

Use the stopped-writer, complete-backup and compatible-restore approach from
[Foundry's upgrade notes](https://forgejo.creatidy.com/Creatidy/foundry/src/commit/7edcd82361ddd5778cbc8a6c5ab271eedd6513bd/README.md#upgrade-backup-and-recovery).
No Foundry runtime or automation is needed.

1. Prepare the new verified revision in a **different** directory. Retain the
   installed prior build, its exact inputs and the working origin and state
   settings. A changed browser origin is not an update compatibility test.
2. Stop Console and verify no writer, including the local setup or Router CLI,
   is using the state. Back up the **entire** initialized `CONSOLE_STATE_DIR` to
   a new owner-only directory on trusted storage. For example, with an
   operator-selected private backup parent outside the app and state trees:

   ```sh
   umask 077
   SOURCE=$(realpath -e -- "${CONSOLE_STATE_DIR:?set the active state path}") &&
     test "$SOURCE" != / && test -d "$SOURCE" &&
     test -f "$SOURCE/console.sqlite" && test -s "$SOURCE/clock-guard" &&
     node -e 'const db = new (require("node:sqlite").DatabaseSync)(process.argv[1], { readOnly: true }); process.exitCode = db.prepare("SELECT 1 FROM owner WHERE id = 1").get() ? 0 : 1; db.close();' "$SOURCE/console.sqlite" &&
     BACKUP_DIR=$(mktemp -d "${PRIVATE_BACKUP_PARENT:?set the private backup parent}/console.XXXXXXXX") &&
     BACKUP="$BACKUP_DIR/state.tar" &&
     tar -cf "$BACKUP" -C "$SOURCE" . &&
     tar -df "$BACKUP" -C "$SOURCE" &&
     BACKUP_DIGEST=$(sha256sum < "$BACKUP") && BACKUP_DIGEST=${BACKUP_DIGEST%% *}
   ```

   Stop if any step fails. The read-only initialization check prints no owner
   data. Verify owner-only permissions on the state tree, backup directory and
   archive. Record the absolute archive path and `BACKUP_DIGEST` privately with
   the prior build and startup settings, separately from the archive. Do not
   regenerate that digest at restore. The archive holds the entire state tree,
   including `console.sqlite`, `clock-guard`, and Router configuration if
   present. Backups include credentials, hashes and signing material; never
   upload them or attach them to diagnostics. Retain only as long as required
   for recovery and remove obsolete copies using the host's private-data policy.

3. Use the guarded startup command above with `APP` set to the new build, and
   the same state path, bind address and origin. Use only one writer. Verify the
   build serves the expected UI, the original owner can sign in, and the
   existing Router configuration works on explicit refresh. A startup failure
   can occur after a write; never assume it left state unchanged. Unsupported
   state versions fail closed: do not edit schema markers or start with an empty
   state as a repair. Router projections are process-local and rebuild on
   explicit refresh; they have no persisted cache to migrate. Record the new app
   path as active only after verification succeeds.
4. To roll back, stop the new build. Preserve its state privately for diagnosis;
   do not overwrite it. Keep `CONSOLE_STATE_DIR` pointing to the rejected state
   for this verification. Set `OLD_APP` to the retained absolute app path and
   `BACKUP` and `BACKUP_DIGEST` from the original private record. In the same
   shell, create and verify a new recovery copy; retain the exact path returned
   by `mktemp` rather than retyping it:

   ```sh
   umask 077
   REJECTED=$(realpath -e -- "${CONSOLE_STATE_DIR:?set the rejected state path}") &&
     BACKUP=$(realpath -e -- "${BACKUP:?set the verified archive path}") &&
     test -f "$BACKUP" &&
     ACTUAL_DIGEST=$(sha256sum < "$BACKUP") &&
     test "${ACTUAL_DIGEST%% *}" = "${BACKUP_DIGEST:?set the original recorded digest}" &&
     RECOVERY_STATE_DIR=$(mktemp -d "${PRIVATE_BACKUP_PARENT:?set the private backup parent}/recovery.XXXXXXXX") &&
     RECOVERY_STATE_DIR=$(realpath -e -- "$RECOVERY_STATE_DIR") &&
     test "$RECOVERY_STATE_DIR" != "$REJECTED" &&
     tar -xf "$BACKUP" -C "$RECOVERY_STATE_DIR" &&
     test -s "$RECOVERY_STATE_DIR/console.sqlite" &&
     test -s "$RECOVERY_STATE_DIR/clock-guard" &&
     tar -df "$BACKUP" -C "$RECOVERY_STATE_DIR"
   ```

   Stop if any step fails or permissions are not owner-only. This verifies the
   new destination against the full backup of the initialized installation,
   before running a Console command that can open or create state. In this same
   shell, with the server still stopped, revoke sessions in the verified copy:

   ```sh
   (cd "${OLD_APP:?set the prior app directory}" &&
     CONSOLE_STATE_DIR="${RECOVERY_STATE_DIR:?set the recovery state directory}" \
     node server/bootstrap.ts revoke-sessions)
   ```

   Do not start recovery unless revocation succeeds. Check restored Router
   settings while the server is still stopped. If a connection should no longer
   exist, clear it in the recovery copy:

   ```sh
   (cd "${OLD_APP:?set the prior app directory}" &&
     CONSOLE_STATE_DIR="${RECOVERY_STATE_DIR:?set the recovery state directory}" \
     node server/router-cli.ts clear)
   ```

   If reconfiguring the connection, instead use the authorized observer origin
   and an absolute path to the private observer key file, supplying the key on
   stdin:

   ```sh
   (cd "${OLD_APP:?set the prior app directory}" &&
     CONSOLE_STATE_DIR="${RECOVERY_STATE_DIR:?set the recovery state directory}" \
     node server/router-cli.ts set "${ROUTER_OBSERVER_ORIGIN:?set the observer origin}" \
     < "${OBSERVER_KEY_FILE:?set the private key file path}")
   ```

   Stop if the selected Router configuration command fails. Local removal does
   not revoke the producer credential; revoke a lost or compromised key in
   Router itself. Record the prior app path and recovery state directory as
   active, with the original bind and exact origin. For the first recovery start
   and every later start, use the guarded startup command above with those
   recorded values from a clean shell, **without a Kernel owner descriptor**.
   Sign in again. See the command journal continuity limit below. A restore
   discards Console writes made after the backup and does not undo any producer
   effects.

Removing an obsolete app directory or discarding an in-memory view does not
delete Console state, cancel a task or alter producer state. Keep app files,
private state and backups separate; don't remove state to uninstall app files.
There is no automatic migration rollback, export/upload or release implied by
this procedure. Use [security guidance](SECURITY.md) for non-sensitive
reporting; do not disclose secrets or private metadata in a public issue.

### Installation Verification

With two separately built, trusted archive installs and locked development
dependencies available in a trusted checkout, run from the checkout:

```sh
node tests/installed-lifecycle.mjs "$OLD_APP" "$NEW_APP"
```

Use absolute paths. The older build used for #11 is
`a21915b8d97e78baf843d05be214039fe1e25867`; the newer build must have different
browser assets. Both use state schema 3 for the verified compatible pair, so no
schema migration is needed for that pair. The test uses isolated synthetic state
and the documented Router observer v1 snapshot/replay contract at
`8fc4f91ff1aa4c52f4738d436fc2ac12d0b8acb1`. It does not talk to a real producer,
modify either installation, or prove another revision pair. The usual
`make check` is checkout validation, not installation evidence. See the #11
delivery record for the exact candidate and results.

### Experimental Supervised Owner Channel

The optional Linux-only descriptor check does not establish installed producer
conformance. Build it explicitly with `npm run build:native-owner`; there is no
install hook or downloaded native package. It requires Node `24.19.0`, its
matching headers at `../include/node` relative to the Node executable, and a
trusted system C compiler available as `cc`. The build checks the Node and
header version, compiles the Apache-2.0 Console source with the specified flags,
and atomically writes `.cache/native/owner-receiver.node`. Different compilers,
libc versions and target architectures may produce different binary bytes; this
is not a cross-platform or bit-reproducible release artifact. The normal static
`dist` build does not include this addon or a Node runtime. The build uses
Node's MIT-licensed N-API headers without vendoring them. The local Linux build
dynamically links the system C library. Any future distribution of Node, libc,
or a native binary must independently include applicable licenses and validate
its actual artifact and target platform.

Only a trusted supervisor may opt in: set `CONSOLE_KERNEL_OWNER=1`, supply
`CONSOLE_KERNEL_OWNER_SCOPE`, `CONSOLE_KERNEL_OWNER_PRODUCER`, and
`CONSOLE_KERNEL_OWNER_RECIPIENT` from independently trusted configuration, and
append the inherited descriptor as the sole argument after `server/main.ts`. The
supervisor must select and protect the executable, addon, arguments and
environment; prohibit Node preloads, loaders, injected libraries and other
startup code; and ensure no thread or child can spawn with the descriptor before
the native check sets close-on-exec. Node startup occurs before application
code, so this code cannot retroactively prevent a preload or earlier fork.
Close-on-exec does not prevent an explicit descriptor transfer or inheritance
across fork without exec. The channel and checkout must be protected from
hostile local processes; the labels check pairing, not cryptographic or durable
identity.

The check accepts only a connected Unix stream descriptor at least 3, sets and
verifies `FD_CLOEXEC`, reads one framed greeting of at most 65536 bytes with a
five-second deadline, and validates the exact Kernel #124 greeting. It retains
the channel for authenticated fixed proposal-chunk reads, with a 4 MiB aggregate
limit and digest validation, and can deliver reviewed, revision-bound approve
commands using independently provisioned Kernel authority. Startup fails closed
on a missing addon, invalid descriptor, mismatch, malformed frame or timeout.
The default startup does not load the addon or use a descriptor. This is a
synthetic verification path, not a supported deployment recipe or live
integration receipt. Proposal text is untrusted; declarations do not establish
effective host policy. A historical receipt is not proof of current authority or
effect. Replay is restricted to the original channel. A lost reply remains
unknown unless the read-only disposition contract proves a historical receipt or
an exact terminal refusal. Only opt in to disposition when the trusted
supervisor has established custody of the authoritative original journal; use a
history-only replacement when command authority is not needed. A fresh channel,
matching labels and matching paths alone do not suffice. Other owner actions are
unsupported. No real live mutation is authorized without separate owner
authorization. Synthetic evidence does not satisfy #11 installation or #12
producer/browser conformance.

`make bootstrap` creates `bootstrap-token` in the private state directory with
mode 0600, expires in 15 minutes, and refuses once an owner exists. Read it only
from the trusted local machine and enter it in the setup form; do not commit,
share or log it. After an expired or abandoned setup, remove that token file
locally before issuing a replacement. Successful setup consumes the database
authority and removes the token file. `CONSOLE_STATE_DIR` selects a private
owner-only directory; the default is `~/.local/share/creatidy-console`.

`make start` defaults to loopback HTTP at `http://127.0.0.1:4173`; local HTTP is
not confidential against untrusted local users or processes. `CONSOLE_ORIGIN`
sets the exact browser origin; HTTPS requires `CONSOLE_TLS_KEY` and
`CONSOLE_TLS_CERT` paths and never falls back to HTTP. `CONSOLE_BIND_HOST`
defaults to `127.0.0.1`; HTTP binds only loopback. Explicit non-loopback HTTPS
exposure still needs appropriate network, certificate and operational security.
An inherited Kernel descriptor that enables approval or disposition requires a
loopback listener and a loopback browser origin. Do not proxy that listener to a
remote browser. `CONSOLE_STATIC_DIR` optionally selects the built UI directory
instead of `dist`. The application does not trust forwarded headers. Sessions
have 30-minute idle and 24-hour absolute limits; logout revokes the current
browser session. An observed backward system-clock change revokes all sessions
and outstanding setup authority, including after restart; sign in again or issue
fresh setup authority. The application cannot detect a clock change that occurs
entirely between observations. Keep the host clock reliable.

For the Router-only observer, first obtain a separately scoped Router observer
key using Router's own administration. In the signed-in, local Console, select
**Set up Router observer** (or **Edit observer settings**). Enter the exact
Router origin, such as `http://127.0.0.1:8000`, and the observer key. Do not
enter an admin, worker, or inference credential or save the key in browser
autofill. **Save observer settings** writes to the running Console's active
state; no CLI, state path or restart is needed. **Refresh Router** verifies the
saved connection with an observation. A save is not verification; a denied or
unavailable observation does not prevent correcting the saved settings. After an
interrupted save, review the currently displayed configuration before editing
again.

For local maintenance, the equivalent CLI accepts a private key file:
`node server/router-cli.ts set http://127.0.0.1:PORT < /path/to/observer-key`.
The command reads the key from standard input, not an argument, and never sends
it to the browser. Only exact `127.0.0.1` or `[::1]` origins are accepted in
this initial adapter; HTTPS uses normal certificate verification. Loopback HTTP
trusts local processes and is not confidential from untrusted local observers.
With the explicit active state path, `node server/router-cli.ts clear` removes
the connection, including an invalid file that the GUI will not overwrite. The
private `router.json` stores the key in the owner-only state directory; protect
backups and revoke the observer key at Router if compromised. Refresh explicitly
from the signed-in view. Snapshot/replay are read-only producer operations, not
inference or collector refresh. The in-memory projection is disposable; it may
show labeled last-known data on disconnect and is cleared on denial or invalid
configuration. Each displayed group is capped at 200 entries and each resource
at 20 quota facts, with explicit omission counts; responses over 20 MiB or
groups over 10,000 entries are rejected. These are protective bounds, not
measured capacity guarantees. No fixture proves a live installed producer
integration.

To enable the Router administration link, first verify on the trusted local
machine that the configured observer origin also serves a compatible `/admin`
page on the same Router listener. See the
[navigation contract](docs/contracts.md). Rerun the existing command with
`--confirm-local-admin` after the origin and provide the observer key on
standard input as before. Old settings keep the observer working without a link;
rerunning `set` without the flag removes the confirmation. Reverify after
changing the Router build or listener. Saving settings in the GUI also removes
that confirmation; observing a snapshot does not verify administration. Console
must also use a distinct local browser hostname (for example, `localhost` for
Console and `127.0.0.1` for Router on the same machine). Different ports alone
do not isolate cookies. Refresh the observer explicitly after configuration.

### Recover the Console Owner Password

Recovery requires local shell access as the OS user that owns the existing
private Console state. It is not available over HTTP and does not reset a Router
or other producer account. Stop Console and verify its recorded active app path
and absolute `CONSOLE_STATE_DIR`. Use the same state directory, not a new one or
an older backup. Run from the active app directory (`$APP`) in a trusted Bash
terminal with that path exported:

```bash
(
  set +x
  set +a
  cd "${APP:?set the active app path}" || exit 1
  export CONSOLE_STATE_DIR="${CONSOLE_STATE_DIR:?set the active state path}"
  unset new_owner_password confirmation
  IFS= read -r -s -p 'New Console owner password: ' new_owner_password || exit 1
  printf '\n'
  IFS= read -r -s -p 'Confirm new password: ' confirmation || exit 1
  printf '\n'
  [[ "$new_owner_password" == "$confirmation" ]] || { printf '%s\n' 'Passwords do not match.' >&2; exit 1; }
  printf '%s\n' "$new_owner_password" | node server/bootstrap.ts recover-owner
)
```

The command refuses an absent state directory or missing owner and reads the new
password from private standard input, not an argument or environment variable.
It replaces the existing owner's password, revokes all Console sessions and
rotates the signing key in one transaction. Other Console configuration, the
observer key and the command journal stay in place. After success, start Console
with the same settings and sign in with the new password. Do not use this
procedure as a substitute for revoking a compromised key in Router.

For a consistent backup stop the server and copy the complete owner-only state
directory into protected storage. Restoring old state can resurrect revoked
sessions. With the server stopped, run
`node server/bootstrap.ts revoke-sessions` against the restored state before
restarting; this deletes all sessions and rotates the cookie signing key. It
does not reconcile the Kernel owner command journal. Preserve the latest Console
journal and its exact inputs, especially all unresolved commands. An older or
incomplete copy can lack a command that Kernel already received. If continuity
with the latest journal cannot be established, start without the inherited
Kernel owner descriptor (`CONSOLE_KERNEL_OWNER` unset, no descriptor argument).
Keep that capability disabled until continuity has been verified; an empty
restored journal or a fresh login is not evidence that commands were never sent.
Backups contain password hashes and signing material and must be protected like
credentials. A schema version newer than the application fails closed; do not
modify SQLite by hand as an upgrade path.

The check covers formatting, Markdown lint, deterministic local links using an
adopted Markdown parser, current-public-file secret scanning, strict TypeScript,
tests, including the ported workflow contract guards, and an actual Vite build
in an OS temporary directory with cleanup. External URLs are syntax-checked, not
fetched by deterministic gates; verify actual Forgejo issue/review links through
platform evidence. Local heading fragments are not supported by the link
validator; use topic-file links instead.

Follow the [test design and evidence rules](.kilo/rules/validation.md): use
focused development checks, preserve distinct artifact and security evidence,
isolate mutable test state and report skipped evidence explicitly. The current
implementation-side full local and independent code-review gates remain
required; reviewers verify authoritative exact-HEAD CI rather than duplicating
its suite. Targeted reviewer tests are optional investigations; an unavailable
optional check alone does not require COMMENT. CI configuration alone does not
prove a successful run against the current integration subject.

Run `git diff --check` before commit. Stage only intended files. Do not track
`node_modules`, `dist`, `.env`, process logs or Agent Manager recovery/worktree
state. No token may enter public `VITE_` configuration or a browser bundle. Do
not track `.task_progress.md`: exclude it through the repository-local Git
info/exclude file before creating it, verify with `git check-ignore -v`, and
never add it to `.gitignore`. Public-file gates already respect local Git
exclusions. Bootstrap/workflow text tests do not certify live loop execution,
permission enforcement, merge authority, producer/auth/event behavior or runner
isolation. Those claims need their own actual runtime/feature evidence.

## CI and Infrastructure Evidence

Forgejo development CI runs for PRs into and pushes to `develop`, installs the
lockfile and invokes the same `make check`. Checkout/setup-node are pinned to
verified immutable official action revisions; no GitHub PR CI, provider
credentials, publication or privileged deployment step is configured.

Repository YAML does not prove runner isolation, allowed network, secret
absence, administrative branch protection or deployment safety. The bootstrap
observation of no branch-protection rules is historical, not current settings
evidence. Passing CI is validation evidence only, not permission to merge;
required checks and server-enforced protection remain binding.

Per the
[owner decision on #14](https://forgejo.creatidy.com/Creatidy/creatidy-console/issues/14#issuecomment-14723),
issue #14 is closed **NOT_REQUIRED / owner-resolved**. Repository protection,
runner administration and Forgejo administrative inspection are owner/operations
concerns outside the agent workflow, not prerequisites for Console development,
agent operation, integration, operational delivery or loop continuation. No
administrative escalation, alternative/private API, private infrastructure
inspection or protection-inspection implementation is required or permitted for
this purpose. Missing administrative evidence cannot make another issue
ineligible. A future administrative-evidence requirement needs a **new explicit
owner task**, not implicit resurrection of #14. This does not certify
infrastructure or weaken browser/product security, producer contracts,
validation, review or live-integration gates.

## Independent Review and Budget

Policy origin: current owner workflow-migration mandate and the actual Model
Intelligence reference at `013cbb43e11d7f698d359db5a456d26d8075e34e`. Earlier
bootstrap-only budgets are historical, not another active command policy.

`/finish-pr` permits **at most 10 whole-PR review invocations per issue delivery
by default**, including initial, COMMENT, invalidated reviews and corrected
retries. An exception is effective only under
[implementation discipline](.kilo/rules/30-implementation-discipline.md) and
controlling higher-priority instructions. Persist the next ordinal before every
dispatch in the excluded `.task_progress.md` ledger, keyed by issue/PR and loop
invocation when applicable. Recover the same counter across
finish/phase/task/model/session changes. Missing/ambiguous recovery after
bounded recovery is BLOCKED; no reset and, without an effective exception, no
review 11. At the effective ceiling exact valid APPROVE can proceed; owner
decisions stop, finite infrastructure paths or review budget yield BLOCKED and
remaining actionable findings STOP_REVISE. Do not patch when no fresh-review
slot remains.

Follow the authoritative conversational-independence policy in
[AGENTS.md](AGENTS.md). Freeze exact HEAD/base/merge-base and clean source.
Every complete PR review is a fresh foreground read-only `pr-reviewer` session;
never resume it, self-approve or feed it prior findings, implementation
reasoning or a desired verdict. Parent makes no edits/branch switches while it
runs. The unchanged structured JSON result is the native handoff, not owner
copy/paste or a platform review comment. The reviewer definition owns its
inherited model binding, deny-by-default permissions and exact-subject contract,
with Console URL, optional targeted Node validation and technical
self-remediation guidance. Its permissions and stable JSON result schema remain
unchanged. A changed HEAD/base invalidates approval.

Only explicit `/loop` may integrate an open/unmerged develop PR after fresh
issue/gate/label/authority and exact approval/currentness/check revalidation.
Verify actual merge, merge-commit presence and approved HEAD ancestry in
develop, then acceptance before completed closure; verify closed state, safely
return the same checkout to clean current develop and rebuild SELECT. No
alternative REST or direct Git integration, force/auto-merge or unauthorized
branch deletion.

For genuine architecture/product/public-contract/security/licensing/cost/access/
destructive/incompatible-acceptance/material-scope/owner-reserved decisions,
STOP_AND_ASK stops the entire loop with exact subject/evidence, alternatives,
trade-offs and recommendation. Routine safe reversible choices are autonomous.
STOP_REVISE/BLOCKED also stop the invocation; no eligible issue gives
QUEUE_EMPTY, not product completion or permission to invent work.

Commands/agents are workspace-runtime configuration; adding files does not prove
they are loaded. Reload may be needed. A missing native reviewer/tool is a
technical remediation/failover case before a finite blocker, never permission to
use parent self-review, another controller or a silent model fallback. Offline
contract tests do not execute `/loop`.

Record substantive native verdict separately from stored Forgejo state.
Shared-author COMMENT is not formal APPROVED; publication is optional, never
orchestration state, and cannot bypass branch protection or prove live
readiness.

## Technical Blockers

A blocker is not automatically an owner decision. Apply the shared contract to
implementation, loop, review and remediation: diagnose Class A execution/tool/
environment failures and attempt the smallest safe authorized remedy before
owner escalation. Class B architecture, authority, security, scope, cost or
other owner commitments retain STOP_AND_ASK. Record the exact decision, why it
is owner-controlled, considered autonomous paths and why they cannot resolve it,
plus the smallest materially distinct choices before asking. BLOCKED requires
exhausted authorized paths/budgets or an external condition without a
workaround; report the exact capability, not an artificial owner question.

Default technical remediation is capped at three attempts per distinct obstacle
across reentry with a recorded finite time limit. Each retry changes a diagnosed
condition. Failed/COMMENT whole-PR dispatches still consume the next ordinal
within the effective ceiling. Prefer explicit sanitized synthetic environments,
approved locked tool repair, temporary exact-object checkouts, or ephemeral
containers as needed, not Docker automatically. Containers do not authorize
persistent services, broader network/secret access or product dependency
adoption. Do not expose credential directories or real inherited secrets;
environment-inheritance tests inherit synthetic values. Reviewer permissions
remain deny-by-default.

Distinguish defects from infrastructure failure and judgment uncertainty. Use
another available authorized fresh independent reviewer/tool path automatically
within budget, with unchanged whole-PR/JSON/exact-SHA requirements.
Independently inspect public pinned source claims when material to the PR, using
alternative reads or isolated fetch/clone if needed; an implementer's report
cannot replace that proof. No owner relay, self-approval, silent model fallback,
skipped validation or broadened scope. Text tests guard these instructions, not
actual runtime isolation or automatic failover.
