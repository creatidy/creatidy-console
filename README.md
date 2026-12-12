# Creatidy Console

Public, local-first operator interface for Creatidy. The intended experience
answers: **What is working? Why did the system make these decisions? Does it
need anything from me?**

Forgejo is canonical for source, issues and review:
<https://forgejo.creatidy.com/Creatidy/creatidy-console>. GitHub is a one-way
public mirror, not a second development workflow.

## Current Status

The authenticated local application foundation delivered in
[#31](https://forgejo.creatidy.com/Creatidy/creatidy-console/issues/31) provides
owner setup, login and durable sessions. The in-progress Router-only observer
view accepts a locally configured, separately scoped observer key and uses only
the producer's read contract. There are no live task views, general product
commands, notifications or production installation guarantees. Synthetic tests
are not evidence of an installed Router connection, and the UI does not simulate
healthy resources.

An optional Linux supervisor-launched Kernel channel supports authenticated
inspection of a digest-verified proposal and bounded snapshot facts. A reviewed,
revision-bound approve command requires independently provisioned Kernel
authority. Default startup has no Kernel capability; other owner actions are
unsupported. A historical receipt is not a current grant or proof of effect. A
lost reply remains unknown unless the supervisor-bound read-only lookup proves
the exact historical receipt or a terminal refusal. Real live mutation requires
separate owner authorization. Synthetic tests do not prove an installed or live
producer connection; #11 installation and #12 conformance gates remain open. MI
offline files can be inspected as untrusted evidence without connecting to MI or
activating a publication.

Console presents producer-owned facts and delivers authorized commands to their
owners. It is not a scheduler, harness, inference gateway, model catalog, shared
database or replacement for Router administration or Forgejo.

## Local Installation

The [local installation procedure](CONTRIBUTING.md) uses a pinned source
archive, the existing Make targets and the authenticated server. Keep private
state outside the installed application tree so updates can be staged alongside
the previous version. A Router-only setup does not need Kernel or MI. This is a
trusted-host loopback procedure, not remote hosting or a signed release.

## Development

Use the declared Node/npm versions, then `make install`, `make build`,
`make bootstrap` and `make start`. The setup command writes a short-lived
authority to a private local file and prints its location. Open
`http://127.0.0.1:4173` on the same trusted machine, use that authority to set
the owner password, then sign in. `make check` runs the repository checks.
Loopback HTTP is not confidential against untrusted local observers. See
[contribution guidance](CONTRIBUTING.md) for exact commands and evidence limits.

`develop` is the integration/default branch. Normal work uses one selected
issue, one focused branch and one independently reviewed PR into `develop`.

Repository-local commands: `/implement-issue`, `/review-pr`, `/finish-pr` and
`/loop`. Standalone implementation requires owner issue selection; review is
read-only; finish remediates but never merges. Only an explicit owner `/loop`
invocation authorizes deterministic canonical issue selection and exact-approved
Forgejo PR integration into `develop`, verified acceptance/issue closure, then
selection again. It uses one primary implementation checkout and a persistent
excluded review ledger, with bounded temporary isolation/technical remediation
before owner escalation, not a second controller or Scarcity Router operation.
Main, promotion, release and deployment remain outside this authority. See
[contribution guidance](CONTRIBUTING.md) and [agent entry point](AGENTS.md).

## Authoritative Context

- [Documentation index](docs/README.md): one home per topic.
- [Product and boundaries](docs/product.md): mission, scope and decisions.
- [UX and states](docs/ux.md): journeys and low-fidelity interaction
  descriptions.
- [Contracts and evidence](docs/contracts.md): verified producer behavior and
  gaps.
- [Security and privacy](SECURITY.md): threat model and authority boundaries.
- [Technology and reuse](docs/decisions.md): initial toolchain and alternatives.
- [Roadmap and traceability](docs/roadmap.md): actual issues, G01-G13 and gates.
- [Agent guidance](AGENTS.md): concise development instructions.

[Bootstrap issue #1](https://forgejo.creatidy.com/Creatidy/creatidy-console/issues/1)
holds delivery/review evidence. GitHub issues are disabled to avoid a parallel
backlog. Source guidance is host-neutral; canonical issue and PR creation remain
usable.

[Workflow migration #16](https://forgejo.creatidy.com/Creatidy/creatidy-console/issues/16)
records the owner-authorized development command migration, not Console runtime
or producer integration functionality.

Licensed under Apache-2.0. See [LICENSE](LICENSE), [NOTICE](NOTICE) and the
[reuse record](docs/decisions.md). No proprietary DemandTrace code/assets are
copied.

## Launch a Saved Development Project

Use a trusted Linux or WSL2 checkout with util-linux `flock`. Install the direct
native Kilo CLI from a qualified release (7.8.40 or 7.8.32) at
`/usr/local/bin/kilo` or `/usr/bin/kilo`, checked in that order. The executable
and its parent directories must be root-owned and not group- or world-writable;
symlinks and npm shims are not used for discovery. An optional
`CONSOLE_KILO_BINARY` override accepts a trusted absolute path to the native
executable. Only one launch can be active per Console state directory. Set up
the local Console owner, configure the loopback Router observer in Console, and
save the repository and exact logical Router model under **Development
project**. The checkout must already exist and have the selected repository as
its Forgejo `origin`, declared directly in the repository's Git config. The
isolated Git check ignores system and user config and rejects checkout-local
includes, URL rewrites, and per-worktree config. No Forgejo token or cloning is
required for launch.

At the Router, issue a dedicated inference client with
`authorization.inference_only: true` and a restriction to the intended model or
resource. Router provisions and enforces this policy; Console cannot verify the
scope of an opaque key. Native worker lanes are unsupported. Issue a separate
execution-only observer scoped to that client (`observe_execution_client_id`).
Do not use the Console inventory key, an administrator credential or a provider
API key. From the Console source directory, pass the two keys from a private
file or secret manager on standard input, in order (inference first, execution
observer second; one per line):

```bash
npm run kilo:project -- configure /path/to/checkout < /private/path/to/two-key-input
```

Use the same `CONSOLE_STATE_DIR` as the Console process when it is customized.
Keep Console state and the temporary Kilo home outside the project checkout.
Configuration uses the Router connection already saved in Console. Set up the
project keys again after clearing or replacing that connection, even if its
address is unchanged. For each launch, run one command; no model, Router
endpoint or key is passed on the command line:

```bash
npm run kilo:project -- launch /path/to/checkout
```

If Router advertises reasoning efforts for the selected model, add
`--reasoning-effort VALUE` after the checkout path. Kilo reports the values
advertised by Router if the option is missing or unsupported and sends no
completion in that case. No effort is chosen automatically.

In **Development project**, select **Check latest launch** to see the selected
model and Router-confirmed target for each captured request, including tool
continuations. No request or decision ID is entered. Each check produces a dated
snapshot of the newest launch with captured responses at check time; later
changes require a new check. A startup attempt without a response does not
replace earlier evidence. The launch uses Kilo's normal terminal interface with
an isolated profile and local provider plugin, no other provider and no project
MCP; it is not an OS sandbox. This profile enables only the native `question`
tool. An answer completes one pending question and grants no future tool or
workspace permission. File reads, search, shell and editor tools are disabled.
Migrated workspace rules are not included in the automatic prompt. Telemetry and
sharing are disabled. Managed Kilo config and legacy workspace MCP configuration
are refused. Use `npm run kilo:project -- clear` to remove the locally stored
pair. A cleared or replaced connection or key pair blocks new requests in open
Console-launched Kilo sessions. This does not cancel requests already sent or
revoke Router grants. Revoke both grants at Router when no longer needed.
