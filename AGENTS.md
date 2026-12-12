# Repository Guidance

Creatidy Console is the public local-first operator interface. The current
scaffold is not a live cross-product console; the owner has approved a
Console-owned authenticated application server and durable sessions as the next
architecture. Read README.md, docs/product.md (ownership/decision authority),
docs/contracts.md (producer evidence), SECURITY.md, docs/roadmap.md (registered
gaps), CONTRIBUTING.md and the following rules before work; do not rely on
automatic nested discovery:

- `.kilo/rules/10-task-system.md`: owner selection, branch and delivery gates.
- `.kilo/rules/20-forgejo-mcp.md`: repository authority and tool boundaries.
- `.kilo/rules/30-implementation-discipline.md`: product, reuse and scope
  limits.
- `.kilo/rules/40-local-search.md`: evidence and local working context.
- `.kilo/rules/validation.md`: repository-owned checks and handoff evidence.

Commands: `/implement-issue <number|URL|unambiguous title>`,
`/finish-pr <Forgejo PR number|URL>`, `/review-pr <Forgejo PR number|URL>` and
`/loop`. A plain `Implement issue #N` follows the implementation workflow.
`/finish-pr` authorizes bounded in-scope remediation on the selected PR, not
additional issues or merging. It consumes native `task` results directly, with a
default maximum of 10 whole-PR reviews per issue delivery, including
initial/COMMENT/retries. A bounded owner-authorized exception is effective only
under `.kilo/rules/30-implementation-discipline.md` and controlling
higher-priority instructions; the excluded ledger preserves every ordinal across
reentry. `/review-pr` is standalone read-only review using the same
`.kilo/agents/pr-reviewer.md` agent under the conversational-independence policy
below; implementation self-review and resumed reviewers do not qualify. Every
changed HEAD/base requires a fresh whole-PR review. Forgejo review publication
is optional, never orchestration state. No external controller exists.

Only an explicit owner `/loop` invocation delegates autonomous selection and
approved PR merge to develop/completed-issue closure. Its primary context is the
sole orchestrator, reusing implement-issue/finish-pr and the stable reviewer
contract. Read `.kilo/command/loop.md`: refresh all canonical open issues each
cycle, exclude exact invalid/wontfix/duplicate labels case-insensitively, verify
explicit gates, then order by explicit priority, required ordering and oldest
registration. Issues, not open PRs, are planning authority. Stop the entire
invocation for STOP_AND_ASK, STOP_REVISE or BLOCKED; no eligible issues yields
QUEUE_EMPTY. This does not authorize product GO, cross-repository mutation,
Scarcity Router operation, main, releases or deployments. Standalone
implementation remains owner-selected and unmerged; standalone review remains
read-only.

An explicit owner documentation/planning mandate may authorize issue
registration; it does not select those functional issues for implementation. All
documentation, issues and review records are English. Preserve accepted Console
architecture, producer/browser security boundaries and public/private license
distinctions. Documentation approval is not verified consumer integration or
live task readiness.

Use one primary implementation checkout and ordinary issue branches. Temporary
worktree/checkout or ephemeral container isolation is allowed for bounded
technical remediation under `.kilo/rules/30-implementation-discipline.md`. Only
one context may mutate the implementation checkout. Review the exact frozen Git
objects/current clean PR branch read-only in this checkout; the parent must not
edit or switch branches while the reviewer task is running. Never stash/reset
unrelated changes to make branch switching possible.

`.kilo/command/*` and `.kilo/agents/*` are loaded by the Kilo workspace runtime;
availability is not dynamically guaranteed when files appear. After adding or
changing commands, a VS Code/Kilo workspace reload may be required. The current
repository checkout supplies its local commands/agents/rules. A missing native
agent/task requires diagnosed authorized independent failover before a finite
tool blocker, never parent self-review or external orchestration. Class A
engineering failures must be self-remediated within finite budgets before owner
escalation; Class B owner commitments alone normally cause STOP_AND_ASK.
Preserve failed/COMMENT review ordinals, exact-HEAD approval and the shared
durable decision/BLOCKED contracts. Never expose ambient secrets for fixture
inheritance or weaken acceptance/permissions to make progress.

Policy origin: current owner workflow-migration mandate and current Model
Intelligence reference; product boundaries remain Console-owned. Earlier
bootstrap-only budgets are historical, not a second active workflow policy.

## Testing Policy

Contributors and agents must write the minimum sufficient set of reliable tests
for correctness. Apply the evidence, isolation and CI rules in
`.kilo/rules/validation.md`. Before adding a test, answer all four questions:

1. What plausible defect, regression or contract violation would it detect?
2. Why would that defect matter?
3. Does existing verification already detect it?
4. Is this the simplest reliable way to detect it?

If any answer is unsatisfactory, do not add the test. Prefer the strongest
relevant evidence at reasonable maintenance cost, whether unit, integration,
end-to-end, schema validation, static analysis or another existing check. Reuse
or extend existing tests first. Add infrastructure, dependencies, fixtures or
abstractions only for a demonstrated need.

Test observable requirements, invariants, state transitions and meaningful
failures, not incidental implementation details or accessible private internals.
Do not mirror production logic in assertions or substitute mock setup and call
sequences for outcomes. Avoid excessive mocking. Test static documentation,
Markdown formatting, configuration literals, cron expressions, dependency or
framework behavior only when they embody an explicit, meaningful contract.

Requirements and approved contracts outrank incidental behavior in tests. Tests
do not create requirements. Do not test hypothetical requirements or unsupported
uses. Review each test for necessity, independence, reliability and maintenance
cost. Removing redundant or low-value tests is an improvement when it preserves
meaningful evidence. Coverage percentages and counts of tests, assertions or
passes do not establish correctness by themselves.

## Independent Review — Conversational Independence

An independent review MUST use a fresh, separate reviewer session without the
implementation agent's prior conversational context.

Reviewer independence means independent reasoning and conversational state. It
does NOT require an isolated filesystem, separate worktree, separate checkout,
container, sandbox, duplicated Git repository, custom permission profile, or
independent runtime infrastructure.

The reviewer may use the same repository, working directory, Git objects, tools,
and existing execution environment as the implementation agent.

The reviewer receives the minimum sufficient context: the task, scope,
acceptance criteria, exact source/PR references, and necessary source-access
instructions.

Do not transmit the implementation conversation, implementation rationale,
private deliberations, or a desired review verdict.

The reviewer evaluates the actual implementation independently and reports
material findings, limitations, and a clear verdict.

Read-only reviewer behavior, exact source identification, and source stability
during review remain mandatory.

A separate execution environment may be used only when justified by a concrete
technical necessity, not merely to establish reviewer independence.

For owner-authorized autonomous development workflows, use supported native
agent/session-management facilities to create the ordinary reviewer session and
deliver its result automatically.

Do not require the owner to manually copy reviewer prompts, transfer answers, or
approve ordinary technical operations between agents.

Prefer the existing agent framework's native session functionality. Do not build
a second orchestrator, shell-based model launcher, HTTP inference wrapper, or
custom security infrastructure.

A separate model family may improve review quality but is not a prerequisite for
independence.

Existing finite review budgets, genuine owner decisions, acceptance gates, and
explicitly mandatory manual security reviews remain binding.
