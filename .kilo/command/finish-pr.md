---
description:
  Finish an existing PR through bounded native review and in-scope remediation
---

# Finish PR

Finish the owner-selected Forgejo PR: $ARGUMENTS

Operate in the primary implementation context. Read AGENTS.md and its rules.
This invocation authorizes only the selected PR's linked issue scope and normal
remediation commits/pushes; no additional issue, replacement PR or merge. An
explicit owner `/loop` may reuse this procedure in its sole primary context;
selection/merge/closure authority lives only in loop.md, never in `/finish-pr`.

Delivery budget: at most 10 whole-PR review invocations per issue delivery by
default, unless a bounded owner exception is effective under
`.kilo/rules/30-implementation-discipline.md` and higher-priority instructions,
INCLUDING the initial review, COMMENT, invalidated reviews and corrected
retries. Before the first review verify `.task_progress.md` is Git-locally
excluded, then append a delivery ledger keyed by issue/PR (and `/loop`
invocation ID if applicable). Before EVERY whole-PR review dispatch
reserve/persist the next review ordinal, frozen SHAs and pending result. Record
returned verdict, remediation commits and checks. Reinvoking `/finish-pr`,
changing phase, reviewer task, model or session MUST reuse the same delivery
counter, not initialize zero. If prior dispatch/count recovery is ambiguous or
unavailable, attempt bounded recovery from durable evidence; unresolved recovery
is BLOCKED. Do not erase history or reset a stopped delivery; STOP_REVISE still
requires an explicit owner decision, not a new PR/name.

Apply `.kilo/rules/30-implementation-discipline.md` throughout: classify Class A
engineering/execution versus Class B owner decisions before returning control.
Use bounded technical self-remediation, sanitized synthetic environments and
authorized independent failover before BLOCKED. Record diagnosis, finite
attempt/time limit, changed conditions and outcomes alongside preserved
ordinals. Only a genuine commitment uses OWNER_DECISION_NEEDED and its durable
decision contract; equivalent review execution choices are autonomous.

1. Fetch actual PR metadata and linked issue via `forgejo-mcp`. Require the
   canonical owning repository identity, an open, unmerged PR targeting
   `develop`, and exact head/base refs and SHAs from MCP metadata. Verify the
   canonical Git remote, fetch current base/head objects and inspect
   status/branches. Use ONE primary implementation checkout; safely switch to
   the existing PR branch, or create its local tracking branch at the fetched PR
   HEAD if absent. Never create a replacement branch. Temporary
   worktree/checkout isolation is permitted under the shared contract,
   preserving one mutator and the same PR/ledger. Never stash/reset or overwrite
   others' work. Unrelated uncommitted changes preventing safe switching, local
   divergence or conflicting work require diagnosis and safe isolation before a
   precise exhausted blocker or genuine owner decision.
2. Require the current PR branch to be clean and match MCP HEAD. Freeze exact
   HEAD, base and merge base; the implementation agent runs required
   `make check`. Prepare an offline locked environment only for chosen targeted
   reviewer tests and inspect reviewer permissions. Review frozen
   objects/current clean branch in this prepared checkout. The parent must not
   edit/switch branches while the reviewer is active. Missing native task/agent
   requires bounded diagnosis and an available authorized independent path,
   never permission to self-review, expand permissions or add an external
   service.
3. On reentry, first recover any outstanding non-approval under step 4 and the
   assessment gate before dispatching a new whole-PR review. Otherwise spawn a
   fresh foreground native `task` with `subagent_type: pr-reviewer`,
   `background: false`, no `task_id`. Supply only PR URL/number, exact expected
   HEAD/base and whole-PR review instructions with this checkout path and
   neutral execution/evidence locations if isolation is needed. Do not supply
   past findings, implementation reasoning or a requested outcome. The agent
   owns the result contract/model. It verifies authoritative exact-HEAD CI
   status and test adequacy; it is not required to rerun the full CI suite.
   Targeted tests are optional for material investigations; unavailable optional
   checks alone do not require COMMENT. Parse its JSON and require the exact
   frozen SHAs and valid field types/verdict. Record the original result
   unchanged. Recheck local HEAD/clean status; a changed or dirty checkout
   invalidates review.
4. Re-fetch PR metadata and canonical develop. APPROVE with empty findings,
   matching current HEAD/base SHAs, clean checkout, successful required
   validation and still open/unmerged develop target yields READY_TO_MERGE /
   APPROVE. Never merge. Changed HEAD/base invalidates approval. A HEAD/base
   change, malformed result or infrastructure failure requires diagnosis and
   changed conditions before another counted fresh whole-PR review. Re-establish
   currentness safely for external changes; never race another writer. Use the
   shared technical attempt/time limit and effective review ceiling, not an
   identical retry. BLOCKED only when no authorized path/budget remains. Never
   retry on a new session/model alone.

   A valid current `APPROVE` bypasses the architect. For a valid current
   `REQUEST_CHANGES` or `COMMENT`, complete the assessment gate below before
   choosing a response. Missing, stale or invalid reviews stay on the technical
   path above; a valid `COMMENT` describing an evidence or infrastructure gap is
   not itself an implementation finding.

5. After assessment, check findings against accepted scope and authority.
   Genuine incompatible acceptance, architecture or material scope decisions
   yield OWNER_DECISION_NEEDED with concrete alternatives. If an assessed
   `REQUEST_CHANGES` leaves no actionable finding or owner decision, preserve
   the original verdict and advice and go to step 8 without a patch. Otherwise,
   for `REQUEST_CHANGES` or an evidenced defect from `COMMENT`, reproduce each
   actionable finding. Before patching check the remaining delivery budget; at
   the effective ceiling return STOP_REVISE without patches that cannot receive
   a fresh review. Remediate all in scope and add regression tests. Classify
   each as direct incomplete remediation or genuinely new semantic/
   architectural defect; record that distinction and the reviewed HEAD/verdict.
6. Run focused validation and full `make check`; inspect status, intended diff,
   full base delta, whitespace and recent commit style. Verify configured and
   effective author/committer are Adrian Tkacz <adrian.tkacz@creatidy.com>.
   Stage only intended files, commit normally and push the SAME PR branch
   through canonical Git. Never amend, squash, force-push or rewrite published
   history. Recheck remote/MCP head and return to step 2 with a NEW reviewer
   task.
7. Without an effective exception, never dispatch review 11. At the effective
   review ceiling an exact valid APPROVE may yield READY_TO_MERGE; genuine
   decisions yield OWNER_DECISION_NEEDED and exhausted infrastructure paths or
   review budget yield BLOCKED. Remaining actionable findings yield STOP_REVISE;
   summarize recurring patterns, especially substantial new
   semantic/architectural defects in producer/consumer contracts. Never reset
   the issue delivery's review count or patch indefinitely. The ceiling is not a
   target: stop as soon as an owner decision is clearly required.
8. For unresolved assessed non-approvals or a failed review dispatch on the
   technical path: distinguish review finding, review infrastructure failure and
   reviewer disagreement/uncertainty. Infrastructure failure is not an
   implementation defect. Diagnose, change environment/strategy and
   automatically use another available authorized independent reviewer/tool path
   under step 4 and the shared contract. Keep failed/COMMENT ordinals; a fresh
   counted review requires changed evidence or execution conditions and an
   available slot. Do not patch merely to trigger another review. Resolve
   judgment from evidence within budget; uncertainty alone is not an owner
   decision. If approval cannot be established and no authorized path remains,
   report `BLOCKED`, never readiness.

Return one final report: issue/PR URLs, every reviewed HEAD/base/verdict, review
ordinals, remediation commits, final exact HEAD, validation/limitations and
exactly one terminal status READY_TO_MERGE, STOP_REVISE, OWNER_DECISION_NEEDED
or BLOCKED. Optional concise final issue/PR comments are reporting only;
reviewer task results are the handoff. Do not require owner relaying, Forgejo
review publication, external orchestration, release, deployment or main
promotion. When reused by `/loop`, READY_TO_MERGE is internal; map
OWNER_DECISION_NEEDED to STOP_AND_ASK and stop the entire invocation. Other
blockers/bounds terminate the loop too, never skip to another issue.
Merge/completion remain loop.md's procedure.

## Non-Approval Assessment Gate

Reuse this gate when `/loop` uses FINISH and on reentry with an outstanding
current non-approval, before any patch, escalation or new review. Recover the
original result and ordinal from the delivery ledger. Use valid advice already
recorded for that exact result or dispatch a fresh foreground native `task` with
`subagent_type: review-architect`. Pass the unchanged review JSON, ordinal,
assigned reviewer mandate, selected issue and accepted criteria, PR and frozen
HEAD/base/merge base, plus relevant frozen diff excerpts and source pointers for
Console's implementation, contracts and decisions. Do not pass a desired
outcome. Do not edit or switch branches while assessment runs.

After the architect returns and before using saved advice, repeat currentness
checks: read the actual local branch and HEAD and require a clean checkout on
the selected PR branch at the frozen HEAD. Refresh canonical PR metadata and
`develop`; require the same open, unmerged Console PR with the same head/base
refs and frozen SHAs. Remote or echoed SHAs do not establish local currentness.
On mismatch do not use the assessment; follow step 4's stale-candidate recovery.
On reentry verify that the adopted issue scope and criteria still match the
assessment inputs against canonical evidence.

Validate the structured advice against the agent contract, including echoed
ordinal, SHAs and verdict, field types, dispositions and unique references to
the original review. Require coverage of every finding and every material
COMMENT concern, including those judged immaterial or outside the mandate. Match
each `limitations[n].concerns[m]` to its concern in the unchanged original
COMMENT limitation. Multiple concerns in one string require separate references
and independently validated dispositions; the limitation index alone does not
establish coverage. `NEEDS_EVIDENCE` must name verified evidence, an unresolved
gap and a concrete next check. Accept empty assessments only when there are no
concerns to assess. Technically prevented or incomplete coverage is not usable,
even if the JSON is valid. In the existing excluded ledger record advice and
technical attempts beside the unchanged original review and its ordinal.
Missing, invalid or incomplete advice is a Class A failure: apply bounded
recovery on the same frozen review and report `BLOCKED` if authorized paths are
exhausted. The assessment does not consume a whole-PR review ordinal; never
bypass the gate with parent self-assessment or a new whole-PR review.

Verify cited evidence before relying on advice. Out-of-mandate or immaterial
concerns do not justify patches. Obtain available evidence within existing
authority before acting on an unresolved concern. An evidenced in-scope defect
follows step 5's remediation and review-budget gates; a genuine Class B owner
decision follows the shared escalation contract. Advice does not change the
review verdict or acceptance, grant new authority, or replace independent
approval. Standalone `/review-pr` remains unchanged.

<!-- Adapted from Model Intelligence 013cbb43e11d7f698d359db5a456d26d8075e34e: Console identity and product-contract context; see NOTICE. -->
