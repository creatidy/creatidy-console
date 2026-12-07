// Adapted from Model Intelligence tests/test_workflow_contract.py at
// 013cbb43e11d7f698d359db5a456d26d8075e34e (Apache-2.0); see NOTICE.
// Offline command consistency guards, not proof of runtime loop execution.
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, test } from "vitest";
import { publicFiles, root } from "../scripts/public-files.mjs";

function text(path) {
  return readFileSync(resolve(root, path), "utf8").trim().replace(/\s+/gu, " ");
}

function eligibilityTransitions() {
  const section = readFileSync(resolve(root, ".kilo/command/loop.md"), "utf8")
    .split("## Post-Selection Eligibility Revalidation")[1]
    .split("## IMPLEMENT")[0];
  const rows = new Map();
  for (const line of section.split("\n")) {
    if (!line.startsWith("| ")) continue;
    const cells = line
      .slice(1, -1)
      .split("|")
      .map((cell) => cell.trim());
    if (cells[0] === "Evidence Class" || /^:?-+:?$/u.test(cells[0])) continue;
    if (cells.length !== 4 || rows.has(cells[0]))
      throw new Error("classification rows must be unique four-column rules");
    rows.set(cells[0], cells.slice(1));
  }
  return rows;
}

function traceDependency(issueId, records, visited = new Set()) {
  if (visited.has(issueId)) return { status: "UNVERIFIED" };
  const path = new Set(visited);
  path.add(issueId);
  const issue = records.get(issueId);
  if (
    !issue ||
    issue.repository !== "Creatidy/creatidy-console" ||
    issue.available === false
  )
    return { status: "UNVERIFIED" };
  if (issue.evidence === "unmet")
    return { status: "GATED", predecessor: issueId };
  if (issue.evidence === "unknown" || issue.dependenciesAvailable === false)
    return { status: "UNVERIFIED" };
  for (const dependency of issue.dependencies) {
    const result = traceDependency(dependency, records, path);
    if (result.status !== "READY") return result;
  }
  return { status: "READY" };
}

function queueOutcome(records) {
  const issues = [...records].filter(
    ([, issue]) => issue.repository === "Creatidy/creatidy-console",
  );
  const outcomes = issues.map(([id]) => traceDependency(id, records));
  if (outcomes.some(({ status }) => status === "UNVERIFIED")) return "RECOVER";
  if (outcomes.some(({ status }) => status === "READY")) return "ELIGIBLE";
  return "QUEUE_EMPTY";
}

describe("ported Model Intelligence workflow contract", () => {
  test("terminal checkpoints trace refreshed Console dependency evidence", () => {
    const records = new Map([
      [
        2,
        {
          repository: "Creatidy/creatidy-console",
          dependencies: [],
          evidence: "unmet",
        },
      ],
      [
        5,
        {
          repository: "Creatidy/creatidy-console",
          dependencies: [2],
          evidence: "satisfied",
        },
      ],
      [
        8,
        {
          repository: "Creatidy/creatidy-console",
          dependencies: [5],
          evidence: "satisfied",
        },
      ],
      [
        10,
        {
          repository: "Creatidy/creatidy-console",
          dependencies: [],
          evidence: "satisfied",
        },
      ],
    ]);
    expect(traceDependency(8, records)).toEqual({
      status: "GATED",
      predecessor: 2,
    });
    expect(traceDependency(10, records)).toEqual({ status: "READY" });

    records.set(2, {
      repository: "Creatidy/creatidy-console",
      dependencies: [],
      evidence: "satisfied",
    });
    expect(traceDependency(8, records)).toEqual({ status: "READY" });

    records.set(11, {
      repository: "Creatidy/creatidy-console",
      dependencies: [12, 13],
      evidence: "satisfied",
    });
    records.set(12, {
      repository: "Creatidy/creatidy-console",
      dependencies: [14],
      evidence: "satisfied",
    });
    records.set(13, {
      repository: "Creatidy/creatidy-console",
      dependencies: [14],
      evidence: "satisfied",
    });
    records.set(14, {
      repository: "Creatidy/creatidy-console",
      dependencies: [],
      evidence: "satisfied",
    });
    expect(traceDependency(11, records)).toEqual({ status: "READY" });
    records.set(15, {
      repository: "Creatidy/creatidy-console",
      dependencies: [16],
      evidence: "satisfied",
    });
    records.set(16, {
      repository: "Creatidy/creatidy-console",
      dependencies: [15],
      evidence: "satisfied",
    });
    expect(traceDependency(15, records)).toEqual({ status: "UNVERIFIED" });

    records.get(2).available = false;
    expect(traceDependency(8, records)).toEqual({ status: "UNVERIFIED" });
    records.get(2).available = true;
    records.get(2).evidence = "unknown";
    expect(traceDependency(8, records)).toEqual({ status: "UNVERIFIED" });
    expect(traceDependency(10, records)).toEqual({ status: "READY" });
  });

  test("unknown evidence cannot exhaust the repository-scoped queue", () => {
    const records = new Map([
      [
        2,
        {
          repository: "Creatidy/creatidy-console",
          dependencies: [],
          evidence: "unknown",
        },
      ],
      [
        5,
        {
          repository: "Creatidy/creatidy-console",
          dependencies: [2],
          evidence: "satisfied",
        },
      ],
      [99, { repository: "Other/other", dependencies: [], evidence: "unmet" }],
    ]);
    expect(queueOutcome(records)).toBe("RECOVER");

    records.get(2).evidence = "unmet";
    expect(queueOutcome(records)).toBe("QUEUE_EMPTY");
    records.set(10, {
      repository: "Creatidy/creatidy-console",
      dependencies: [],
      evidence: "satisfied",
    });
    expect(queueOutcome(records)).toBe("ELIGIBLE");
    expect(text(".kilo/command/loop.md")).toContain(
      "Only a fully refreshed queue with no eligible issue and no `UNVERIFIED` candidate can yield `QUEUE_EMPTY`",
    );
  });

  test("recovery narration remains nonterminal while authorized work continues", () => {
    const loop = text(".kilo/command/loop.md");
    const checkpoint = loop
      .split("## Dependency Evidence Checkpoints")[1]
      .split("## Post-Selection Eligibility Revalidation")[0];
    for (const requirement of [
      "Before honoring an existing WAIT state or returning any terminal status",
      "follow explicit Console dependency edges backward recursively",
      "earliest predecessor whose required gates are not satisfied",
      "A missing edge/page, failed lookup, inaccessible producer record",
      "makes the affected evidence `UNVERIFIED`",
      "One gated chain cannot suppress an independent eligible issue",
      "changed evidence supersedes stale observations for this cycle",
      "`RECOVER` progress/status narration is nonterminal",
      "do not return control, emit a terminal status",
    ])
      expect(checkpoint).toContain(requirement);
    expect(text(".kilo/rules/10-task-system.md")).toContain(
      "Recovery progress narration is nonterminal while authorized work",
    );
  });

  test("pre-delivery gates refresh full selection without stopping or resetting history", () => {
    const transitions = eligibilityTransitions();
    for (const gate of [
      "unmet_prerequisite",
      "missing_producer",
      "missing_contract_artifact",
      "known_dependency_gate",
    ]) {
      const [before, after, history] = transitions.get(gate);
      expect([before, after, history]).toEqual([
        "SELECT",
        "PRESERVE_DELIVERY",
        "retain",
      ]);
      const freshQueue = [3, 7];
      const gatedThisCycle = new Set([3]);
      expect(freshQueue.filter((issue) => !gatedThisCycle.has(issue))).toEqual([
        7,
      ]);
      expect(["BLOCKED", "STOP_REVISE", "STOP_AND_ASK"]).not.toContain(before);
      gatedThisCycle.add(7);
      const eligible = freshQueue.filter((issue) => !gatedThisCycle.has(issue));
      const outcome = eligible[0] ?? transitions.get("all_ineligible_queue")[0];
      expect(outcome).toBe("QUEUE_EMPTY");
    }
    const section = text(".kilo/command/loop.md")
      .split("## Post-Selection Eligibility Revalidation")[1]
      .split("## IMPLEMENT")[0];
    for (const invariant of [
      "BEFORE the first substantive implementation mutation",
      "no implementation commit, no current authorized implementation PR",
      "including documentation/contract work",
      "Prior delivery in another checkout/session still counts",
      "Make no speculative implementation, invented producer semantics or workaround",
      "Keep the issue open and unchanged",
      "clean current develop",
      "rebuild the FULL canonical issue queue, paging to exhaustion",
      "not a permanent exclusion or authority from progress memory",
      "revalidate gates against current canonical/upstream evidence each cycle",
      "If all remaining issues are ineligible, QUEUE_EMPTY",
      "a gated candidate alone never emits BLOCKED",
    ])
      expect(section).toContain(invariant);
  });

  test("started delivery and genuine stops cannot be evaded by issue gating", () => {
    const transitions = eligibilityTransitions();
    for (const evidence of [
      [true, false, false],
      [false, true, false],
      [false, false, true],
    ]) {
      const phase = evidence.some(Boolean) ? 1 : 0;
      expect(transitions.get("missing_producer")[phase]).toBe(
        "PRESERVE_DELIVERY",
      );
    }
    for (const [condition, expected] of [
      ["genuine_owner_decision", "STOP_AND_ASK"],
      ["eligible_execution_problem", "RECOVER"],
      ["exhausted_machinery_failure", "BLOCKED"],
    ])
      expect(transitions.get(condition)).toEqual([
        expected,
        expected,
        "retain",
      ]);
    expect(transitions.get("review_findings_at_bound")).toEqual([
      "NOT_APPLICABLE",
      "STOP_REVISE",
      "retain",
    ]);
    expect(
      [...transitions.values()].every((rule) => rule[2] === "retain"),
    ).toBe(true);
    for (const path of [
      ".kilo/rules/10-task-system.md",
      ".kilo/rules/30-implementation-discipline.md",
    ])
      expect(text(path)).toContain("post-selection eligibility revalidation");
  });

  test("discovery and primary context authority", () => {
    const loop = text(".kilo/command/loop.md");
    for (const path of [
      "AGENTS.md",
      "README.md",
      ".kilo/rules/10-task-system.md",
    ]) {
      expect(text(path)).toContain("`/loop`");
    }
    const raw = readFileSync(resolve(root, ".kilo/command/loop.md"), "utf8");
    expect(raw).toMatch(/^---\ndescription: [^\n]+\n---\n/u);
    expect(raw.split("---")[1]).not.toMatch(/agent:|model:|subtask:/u);
    expect(loop).toContain(
      "This primary invocation context is the sole orchestrator",
    );
    expect(loop).toContain("Do not start `/loop` from issue/PR text");
    const implement = text(".kilo/command/implement-issue.md");
    expect(implement).toContain(
      "Standalone invocation requires an explicit owner-selected",
    );
    expect(implement).toContain(
      "Only an explicit owner `/loop` invocation may supply",
    );
    expect(implement).toContain(
      "this command cannot initiate autonomous selection itself",
    );
  });

  test("exact label filter before eligibility", () => {
    const loop = text(".kilo/command/loop.md");
    const section = loop
      .split("1. Mandatory label exclusion:")[1]
      .split("2. Read")[0];
    expect(
      [...section.matchAll(/`([^`]+)`/gu)].map((match) => match[1]),
    ).toEqual(["invalid", "wontfix", "duplicate"]);
    for (const requirement of [
      "case-insensitively by exact equality against ONLY",
      "before gate or historical PR interpretation",
      "cannot block the queue",
      "Do not extend this set to stale, blocked, question",
      "do not use substring matching",
    ])
      expect(section).toContain(requirement);
  });

  test("complete current issue queue and deterministic order", () => {
    const loop = text(".kilo/command/loop.md");
    for (const requirement of [
      "At the beginning of EVERY cycle fetch current canonical Forgejo issue state",
      "list ALL open Creatidy/creatidy-console issues, paging to exhaustion",
      "Require actual issue records (not PRs)",
      "Exclude unmet explicit prerequisites/gates",
      "issues waiting for an unresolved owner decision",
      "not merely closed dependency state",
      "Do not invent dependencies from similar prose",
      "explicit priority first, explicit required implementation/gate ordering second, then oldest registration",
      "Explicitly ranked issues precede unranked issues; all unranked issues tie",
      "Equal timestamps break ties by ascending issue number",
      "cyclic ordering",
      "restart SELECT before editing",
      "If no eligible issue remains, report QUEUE_EMPTY",
    ])
      expect(loop).toContain(requirement);
  });

  test("issue not PR is planning authority", () => {
    const loop = text(".kilo/command/loop.md");
    for (const requirement of [
      "The issue is the planning unit",
      "An open PR by itself cannot select work or reorder the queue",
      "Only AFTER selection inspect linked PRs",
      "Historical, superseded or abandoned PRs do not authorize restarting an experiment",
      "Historical STOP_REVISE is not restart authority",
      "Multiple apparently current PRs with no settled disposition require STOP_AND_ASK",
      "merged status alone does not prove acceptance",
    ])
      expect(loop).toContain(requirement);
  });

  test("independent review binds canonical MCP metadata to exact local objects", () => {
    const raw = readFileSync(
      resolve(root, ".kilo/agents/pr-reviewer.md"),
      "utf8",
    );
    // Freeze the security/binding contract semantically: the reviewer stays a
    // read-only subagent with deny-by-default permissions and the
    // inheritance/provider-affinity policy, while permitted non-security
    // fields may evolve without invalidating an otherwise valid change.
    const frontmatter = raw.split("---")[1];
    expect(frontmatter).toContain("mode: subagent");
    expect(frontmatter).toContain('permission:\n  "*": deny\n');
    for (const denied of [
      "external_directory: deny",
      "edit: deny",
      "write: deny",
      "apply_patch: deny",
      "task: deny",
      '"*.env*": deny',
      '"*.task_progress.md": deny',
    ]) {
      expect(frontmatter).toContain(denied);
    }
    for (const allowed of [
      '"forgejo-mcp_get_*": allow',
      '"forgejo-mcp_list_*": allow',
      '"forgejo-mcp_search_*": allow',
      '"kilo debug agent pr-reviewer": allow',
      "npm_config_offline=true npm run typecheck",
      "npm_config_offline=true npm test",
      "npm_config_offline=true make check",
    ]) {
      expect(frontmatter).toContain(allowed);
    }
    expect(frontmatter).not.toContain("git ls-remote https://");
    for (const denied of [
      '"git ls-remote * -*": deny',
      `'git ls-remote *"-*': deny`,
      `"git ls-remote *'-*": deny`,
    ]) {
      expect(frontmatter).toContain(denied);
    }
    expect(frontmatter).not.toMatch(/^model:/mu);
    expect(frontmatter).not.toMatch(/^variant:/mu);
    expect(frontmatter).not.toContain("gpt-6.1-sol");
    const reviewer = text(".kilo/agents/pr-reviewer.md");
    for (const requirement of [
      "read-only Forgejo MCP",
      "repository identity is exactly `Creatidy/creatidy-console`",
      "open, unmerged, and targets `develop`",
      "exact `head.sha` / `base.sha` values",
      "Do not use anonymous `git ls-remote` as a prerequisite",
      "both exact commit objects available locally",
      "Independently calculate the merge base",
      "complete merge-base-to-HEAD diff",
      "each as a separate command (do not combine commands with shell operators)",
      "`git status --short`, `git rev-parse HEAD`",
      "`git show --no-patch <base-sha>`, `git show --no-patch <head-sha>`",
      "missing refs/SHAs or a merge-base mismatch mean COMMENT",
      "never request, inspect, print, copy or expose tokens",
      "## Reviewer binding",
      "intentionally does not pin a provider, model, model version or reasoning/thinking variant",
      "inherits the implementation session's effective provider family, model and reasoning/thinking configuration",
      "an OpenAI implementation is reviewed by an OpenAI reviewer",
      "a z.ai implementation is reviewed by a z.ai reviewer",
      "Never silently substitute a provider, model, version or reasoning/thinking configuration",
      "must never delegate review",
    ]) {
      expect(reviewer).toContain(requirement);
    }
    for (const path of [
      ".kilo/command/finish-pr.md",
      ".kilo/command/review-pr.md",
    ]) {
      const command = text(path);
      expect(command).toContain(
        "exact head/base refs and SHAs from MCP metadata",
      );
    }
    expect(text(".kilo/command/review-pr.md")).toContain(
      "Anonymous `git ls-remote` is not required",
    );
    expect(text(".kilo/rules/20-forgejo-mcp.md")).toContain(
      "Anonymous `git ls-remote` is optional corroboration, never a prerequisite",
    );
    const schema = JSON.parse(raw.split("```json\n")[1].split("```")[0]);
    expect(Object.keys(schema)).toEqual([
      "reviewed_head",
      "reviewed_base",
      "verdict",
      "findings",
      "limitations",
      "checks_run",
    ]);
    expect(Object.keys(schema.findings[0])).toEqual([
      "severity",
      "file",
      "line_start",
      "line_end",
      "evidence",
      "consequence",
      "required_remediation",
    ]);
    expect(schema.verdict).toBe("APPROVE | REQUEST_CHANGES | COMMENT");
    const loop = text(".kilo/command/loop.md");
    expect(loop).toContain(
      "Use `.kilo/command/finish-pr.md` in this SAME primary context",
    );
    for (const path of [
      ".kilo/command/loop.md",
      ".kilo/command/finish-pr.md",
    ]) {
      const command = text(path);
      for (const requirement of [
        "subagent_type: pr-reviewer",
        "no `task_id`",
        "fresh foreground",
      ]) {
        expect(command).toContain(requirement);
      }
    }
    expect(loop).toContain("never self-approve or resume a reviewer");
    expect(loop).toContain(
      "Parent makes no edits/branch switches while it runs",
    );
    expect(loop).toContain("Any HEAD/base change invalidates approval");
  });

  test("delivery counter survives reentry", () => {
    const finish = text(".kilo/command/finish-pr.md");
    for (const requirement of [
      "at most 10 whole-PR review invocations per issue delivery",
      "INCLUDING the initial review, COMMENT, invalidated reviews and corrected retries",
      "Before EVERY whole-PR review dispatch reserve/persist the next review ordinal",
      "Reinvoking `/finish-pr`, changing phase, reviewer task, model or session MUST reuse the same delivery counter",
      "attempt bounded recovery from durable evidence; unresolved recovery is BLOCKED",
      "Without an effective exception, never dispatch review 11",
      "without patches that cannot receive a fresh review",
      "not a target: stop as soon as an owner decision is clearly required",
    ])
      expect(finish).toContain(requirement);
    for (const path of [
      "AGENTS.md",
      ".kilo/rules/10-task-system.md",
      ".kilo/command/finish-pr.md",
    ]) {
      expect(text(path)).not.toMatch(
        /(?:at most|maximum) three|THREE remediation/iu,
      );
    }
    const progress = text(".kilo/rules/40-local-search.md");
    for (const requirement of [
      "ordinal reserved BEFORE dispatch",
      "never reset a counter or erase earlier delivery history",
      "Missing/ambiguous recovery after bounded durable recovery is BLOCKED",
      "canonical evidence, never from the ledger",
    ])
      expect(progress).toContain(requirement);
  });

  test("review exceptions remain explicit, bounded and subordinate", () => {
    const policy = text(".kilo/rules/30-implementation-discipline.md");
    for (const requirement of [
      "The default is 10",
      "controlling higher-priority execution instructions permit it",
      "owner explicitly authorizes the identified issue and PR",
      "increased maximum and reason",
      "resumption of a stopped delivery",
      "preserve all earlier ordinals and verdicts; never reset them",
      "An unmerged policy PR, repository wording or a new session alone cannot override controlling instructions",
      "no patch without a fresh-review slot under the effective ceiling",
      "Independent review, validation, security and merge requirements are unchanged",
      "For Console issue #34 / PR #39",
      "PR comment #22232",
      "issue #40 comment #22267",
      "Unicode validation defect found at the review bound",
      "Ordinals 1-10 remain counted",
      "only 11 and 12 could follow",
      "after this policy amendment is integrated into canonical `develop`",
      "That historical restriction is not a standing prohibition",
      "Each later session must verify its own applicable higher-priority execution instructions",
    ])
      expect(policy).toContain(requirement);
    expect(policy).not.toContain(
      "The current execution instructions prohibit review 11",
    );
    for (const path of [
      "AGENTS.md",
      ".kilo/rules/10-task-system.md",
      ".kilo/command/finish-pr.md",
      ".kilo/command/loop.md",
      ".kilo/command/review-pr.md",
      "CONTRIBUTING.md",
    ]) {
      expect(text(path)).toMatch(/effective|controlling/u);
    }
  });

  test("exact approval and loop-only PR merge", () => {
    const finish = text(".kilo/command/finish-pr.md");
    for (const requirement of [
      "selection/merge/closure authority lives only in loop.md",
      "APPROVE with empty findings, matching current HEAD/base SHAs, clean checkout",
      "successful required validation",
      "READY_TO_MERGE / APPROVE. Never merge",
    ])
      expect(finish).toContain(requirement);
    const merge = text(".kilo/command/loop.md")
      .split("## MERGE")[1]
      .split("## COMPLETE")[0];
    for (const requirement of [
      "Only this explicit `/loop` authority permits merging",
      "re-fetch canonical PR metadata and current canonical develop",
      "approved HEAD/base exactly match current remote and local frozen objects",
      "empty findings, clean checkout, successful required `make check`, open/unmerged PR and target develop",
      "return to FINISH with the SAME counter",
      "Recheck selected issue authority/acceptance/gates/labels",
      "`forgejo-mcp_merge_pull_request`",
      "style `merge`",
      "no force_merge, no auto-merge or branch deletion",
      "Unavailable supported merge operation is BLOCKED",
      "never invent direct Git/REST integration or push to develop",
    ])
      expect(merge).toContain(requirement);
  });

  test("pre-merge label exclusion returns to selection nonterminally", () => {
    const loop = text(".kilo/command/loop.md");
    const filter = loop
      .split("1. Mandatory label exclusion:")[1]
      .split("2. Read")[0];
    const merge = loop.split("## MERGE")[1].split("## COMPLETE")[0];
    const exclusion = merge
      .split("Pre-merge exclusion:")[1]
      .split("For nonexcluded issues,")[0];
    expect(
      [...exclusion.matchAll(/`([^`]+)`/gu)].map((match) => match[1]),
    ).toEqual([...filter.matchAll(/`([^`]+)`/gu)].map((match) => match[1]));
    for (const requirement of [
      "fresh canonical MCP issue record",
      "same case-insensitive exact-match filter as SELECT step 1 against ONLY",
      "before other revalidation",
      "do not merge the PR or close the issue as completed",
      "Record that the current delivery became excluded by canonical issue disposition",
      "Leave branch/PR history intact unless separately authorized",
      "return the SAME checkout to clean current develop",
      "checkout-return rules only, not its completion/closure steps",
      "Return to SELECT and rebuild the queue from fresh canonical Forgejo state",
      "This exclusion transition is nonterminal",
      "do not emit STOP_AND_ASK, STOP_REVISE or BLOCKED for the exclusion",
      "Do not broaden this path to stale, blocked, question or other labels",
    ])
      expect(exclusion).toContain(requirement);
    expect(merge.indexOf("Pre-merge exclusion:")).toBeLessThan(
      merge.indexOf("verify approved HEAD/base"),
    );
  });

  test("completion follows verified merge and acceptance", () => {
    const complete = text(".kilo/command/loop.md")
      .split("## COMPLETE")[1]
      .split("## Terminal Reporting")[0];
    for (const requirement of [
      "Verify PR actually merged",
      "recorded merge commit is present in develop",
      "approved HEAD is its ancestor",
      "Verify the linked issue's acceptance against integrated evidence",
      "Only after verified merge AND acceptance",
      "`forgejo-mcp_issue_state_change`",
      "verify actual closed state",
      "Already-merged stale-open issues require the same ancestry/acceptance evidence",
      "Closure/reporting failure is BLOCKED",
      "return this SAME primary checkout to current develop",
      "only fast-forward a nondivergent local develop",
      "Then SELECT again with a fresh canonical queue",
    ])
      expect(complete).toContain(requirement);
  });

  test("stop boundary and repository safety", () => {
    const loop = text(".kilo/command/loop.md");
    for (const requirement of [
      "Return exactly one terminal status: QUEUE_EMPTY, STOP_AND_ASK, STOP_REVISE or BLOCKED",
      "STOP_AND_ASK stops the ENTIRE invocation immediately",
      "never skip the selected issue and continue another",
      "architecture/ product direction",
      "material public-contract changes",
      "business/product GO/STOP",
      "security/privacy expansion",
      "licensing/redistribution acceptance",
      "meaningful new financial cost",
      "external credentials/access",
      "destructive/irreversible operations",
      "incompatible acceptance",
      "material scope expansion",
      "explicitly owner-reserved decisions",
      "exactly one primary implementation checkout",
      "Only one context may mutate it at a time",
      "No stash/reset of unrelated owner work",
      "second controller",
      "Do not use Scarcity Router for model selection, execution, orchestration, telemetry or operation",
      "No mutation outside Creatidy/creatidy-console",
      "Kernel, Router, Model Intelligence, creatidy-onprem and other repositories are out of scope",
      "Never touch main, release or deploy",
      "Never push directly to develop",
      "Do not create speculative issues",
    ])
      expect(loop).toContain(requirement);
  });

  test("all command entry points apply bounded technical self-remediation", () => {
    for (const path of [
      ".kilo/command/loop.md",
      ".kilo/command/implement-issue.md",
      ".kilo/command/finish-pr.md",
      ".kilo/command/review-pr.md",
      ".kilo/agents/pr-reviewer.md",
      "AGENTS.md",
    ]) {
      expect(text(path)).toContain("30-implementation-discipline.md");
      expect(text(path)).not.toMatch(
        /No git worktree|Do not use git worktree|one diagnosed corrected retry|unchanged .*pr-reviewer/u,
      );
    }
    const shared = text(".kilo/rules/30-implementation-discipline.md");
    for (const requirement of [
      "A blocker is not automatically an owner decision",
      "Class A, engineering/execution",
      "Class B, genuine owner decision",
      "at most three technical remediation attempts per distinct obstacle across reentry",
      "finite attempt/time limit",
      "do not rename the same obstacle to reset its budget",
      "every dispatched whole-PR review, including failed/COMMENT attempts, consumes the next ordinal",
      "same relevant inputs and environment",
      "Record the changed hypothesis or execution condition before each attempt",
      "An ephemeral Docker container is an execution/isolation mechanism, not architectural adoption",
      "not Docker automatically",
      "No new persistent service or product dependency",
      "temporary worktree/checkout",
      "mount the repository read-only",
      "only required paths",
      "No privileged mode, Docker socket",
      "existing locked/approved development mechanism",
      "the same branch/PR/ledger",
      "no parallel writers or second controller",
    ])
      expect(shared).toContain(requirement);
  });

  test("practical review separates material inspection from routine CI validation", () => {
    const reviewer = text(".kilo/agents/pr-reviewer.md");
    for (const requirement of [
      "relevant acceptance criteria",
      "complete merge-base-to-HEAD diff and relevant surrounding code",
      "significant correctness defects, regressions and missing edge cases",
      "architectural drift, duplicated responsibilities",
      "violations of producer contracts or accepted decisions",
      "authorization, credentials, trust boundaries and data integrity",
      "tests cover important behavior",
      "Prioritize evidence-based P0/P1/P2 findings",
      "Cosmetic issues and speculative improvements must not block integration",
      "Verify authoritative Forgejo CI status for the exact reviewed HEAD",
      "applicable required checks",
      "Report missing, stale, pending or failed CI exactly, never as passed",
      "distinguish verified status from unavailable job-level detail",
      "The implementation agent and CI own routine validation",
      "Reviewers must not be required to rerun the full CI suite",
      "Targeted local tests are optional",
      "An unavailable optional check does not automatically mean COMMENT",
      "No full security audit, exhaustive unchanged-code inspection, complete producer environment",
      "mandatory security, producer acceptance and final release gates remain binding",
      "do not require separate repositories, installations or infrastructure",
    ]) {
      expect(reviewer).toContain(requirement);
    }
    const validation = text(".kilo/rules/validation.md");
    expect(validation).toContain(
      "the implementation agent still runs required local `make check`",
    );
    expect(validation).toContain("Reviewer full-suite reruns are not required");
    for (const path of [
      ".kilo/command/finish-pr.md",
      ".kilo/command/review-pr.md",
    ]) {
      expect(text(path)).toContain("optional");
      expect(text(path)).toContain(
        "unavailable optional checks alone do not require COMMENT",
      );
    }
    expect(reviewer).not.toContain(
      "cannot execute safely, return the exact capability/environment gap as COMMENT",
    );
  });

  test("secret-safe inheritance and material independent public evidence are mandatory", () => {
    const shared = text(".kilo/rules/30-implementation-discipline.md");
    for (const requirement of [
      "inherit synthetic test values, not the owner's ambient credentials",
      "allowlisted explicit environment",
      "sanitizing HOME alone is insufficient",
      "synthetic HOME, cache and temporary directories",
      "Never mount SSH, cloud, provider, model, Forge, browser",
      "Never copy secrets into images or print environment values",
      "record names or categories instead",
      "Do not silently broaden network, repository or secret access",
      "record the specific evidence gap",
      "credentials are actually required for the selected acceptance",
      "first try an alternative available read path, then isolated fetch/clone of the exact public revision",
      "verify specific material claims and preserve pin/provenance",
      "An implementer's report is not independent verification",
      "neither an implementation finding nor an owner choice",
    ])
      expect(shared).toContain(requirement);
    const reviewer = text(".kilo/agents/pr-reviewer.md");
    expect(reviewer).toContain("without exceeding this allowlist");
    expect(reviewer).toContain(
      "you do not gain Docker or arbitrary execution permission",
    );
    expect(reviewer).toContain(
      "implementer research is not independent evidence",
    );
  });

  test("failover preserves ordinals and escalation requires durable classification", () => {
    const shared = text(".kilo/rules/30-implementation-discipline.md");
    for (const requirement of [
      "review finding",
      "review infrastructure failure",
      "reviewer disagreement/uncertainty",
      "Automatically use an available authorized independent path within both budgets",
      "No parent self-review, resumed reviewer, silent model fallback or permissions expansion",
      "never previous findings, implementer reasoning or a desired verdict",
      "the exact unresolved decision",
      "why it is Class B rather than engineering",
      "reasonable autonomous paths considered",
      "why they cannot resolve it without changing authority",
      "the smallest set of materially distinct owner choices",
      "Do not fabricate alternatives",
      "BLOCKED requires no authorized technical remediation path remaining",
      "unchangeable external condition with no authorized workaround",
      "External conditions need a factual report, not an artificial question",
      "never issue review 11",
    ])
      expect(shared).toContain(requirement);
    expect(text(".kilo/command/finish-pr.md")).toContain(
      "Keep failed/COMMENT ordinals",
    );
    expect(text(".kilo/command/review-pr.md")).toContain(
      "reserve/persist the next ordinal before every whole-PR dispatch",
    );
    expect(text(".kilo/rules/40-local-search.md")).toContain(
      "Preserve failed/COMMENT ordinals and technical attempts across reentry",
    );
  });
});

describe("non-approval assessment contract", () => {
  const finish = text(".kilo/command/finish-pr.md");
  const [procedure, gate] = finish.split("## Non-Approval Assessment Gate");
  const architect = text(".kilo/agents/review-architect.md");

  test("requires current valid non-approval before remediation, including loop and reentry", () => {
    expect(procedure).toMatch(
      /Re-fetch PR metadata and canonical develop.*valid current `APPROVE` bypasses the architect.*valid current `REQUEST_CHANGES` or `COMMENT`, complete the assessment gate below before choosing a response.*Missing, stale or invalid reviews stay on the technical path.*5\. After assessment/u,
    );
    expect(procedure).toContain(
      "first recover any outstanding non-approval under step 4 and the assessment gate before dispatching a new whole-PR review",
    );
    expect(gate).toContain(
      "recorded for that exact result or dispatch a fresh foreground native `task` with `subagent_type: review-architect`",
    );
    expect(text(".kilo/command/loop.md")).toContain(
      "Apply the non-approval assessment gate in `/finish-pr` before choosing a response",
    );
    expect(text(".kilo/command/review-pr.md")).not.toContain(
      "review-architect",
    );
  });

  test("rejects stale subjects and incomplete advice on dispatch and recovery", () => {
    for (const requirement of [
      "After the architect returns and before using saved advice",
      "read the actual local branch and HEAD and require a clean checkout on the selected PR branch at the frozen HEAD",
      "same open, unmerged Console PR with the same head/base refs and frozen SHAs",
      "On mismatch do not use the assessment",
      "ordinal, SHAs and verdict, field types, actions and unique targets in the original review",
      "Require coverage of every finding and every material COMMENT concern",
      "Accept empty advice only when there are no concerns to assess",
      "Technically prevented or incomplete coverage is not usable",
      "beside the unchanged original review and its ordinal",
      "apply bounded recovery on the same frozen review and report `BLOCKED`",
      "does not consume a whole-PR review ordinal; never bypass the gate with parent self-assessment or a new whole-PR review",
    ])
      expect(gate).toContain(requirement);
  });

  test("one COMMENT limitation can contain concerns with different dispositions", () => {
    expect(architect).toContain(
      "separate `limitations[n].concerns[m]` targets for concerns in the same string, numbered in order",
    );
    expect(architect).toContain(
      "`limitations[1].concerns[0]` can use `LOCAL_FIX` while `limitations[1].concerns[1]` uses `VERIFY_FIRST`",
    );
    expect(gate).toContain(
      "Match each `limitations[n].concerns[m]` to its concern in the unchanged original COMMENT limitation",
    );
    expect(gate).toContain(
      "Multiple concerns in one string require separate references and independently validated actions",
    );
  });

  test("either non-actionable verdict preserves the review and skips all mutations", () => {
    expect(procedure).toContain(
      "either assessed verdict (`REQUEST_CHANGES` or `COMMENT`) leaves no actionable finding or owner decision, preserve the original verdict and advice and go directly to step 8 without editing, committing or pushing",
    );
    expect(text(".kilo/command/loop.md")).toContain(
      "without an actionable finding or owner decision use its bounded evidence recovery, not a patch or push",
    );
    expect(procedure).toContain(
      "a fresh counted review requires changed evidence or execution conditions and an available slot",
    );
    expect(procedure).toContain(
      "Do not patch merely to trigger another review",
    );
    expect(procedure).toContain("report `BLOCKED`, never readiness");
  });

  test.each([
    [
      "LOCAL_FIX",
      "within existing scope and authority",
      "follows step 5's remediation and review-budget gates",
    ],
    [
      "NO_ACTION",
      "the accepted remit does not warrant a change",
      "Out-of-mandate or immaterial concerns do not justify patches",
    ],
    [
      "VERIFY_FIRST",
      "which gap could change the response and the specific next authorized check",
      "`VERIFY_FIRST` must name verified evidence, an unresolved gap and a concrete next check",
    ],
    [
      "OWNER_CHOICE",
      "State the decision, distinct options, consequences and why existing authority does not cover it",
      "a genuine Class B owner decision follows the shared escalation contract",
    ],
  ])(
    "%s remains evidence-based advice",
    (disposition, roleGuard, gateGuard) => {
      expect(architect).toContain(disposition);
      expect(architect).toContain(roleGuard);
      expect(gate).toContain(gateGuard);
      expect(gate).toContain(
        "Advice does not change the review verdict or acceptance, grant new authority, or replace independent approval",
      );
    },
  );

  test("the architect checks shared causes using deny-by-default read access", () => {
    expect(architect).toContain(
      "Check whether several observations point to the same defect",
    );
    expect(architect).toContain(
      "Name the responsible Console or producer boundary and the least extensive correction that actually addresses the shared cause",
    );
    const header = readFileSync(
      resolve(root, ".kilo/agents/review-architect.md"),
      "utf8",
    ).split("---")[1];
    expect(header).toContain("mode: subagent");
    expect(header).toContain(
      'permission:\n  "*": deny\n  external_directory: deny\n  read:\n    "*": allow\n    "*.env*": deny\n    "*.task_progress.md": deny',
    );
    expect(
      header.match(/^\s*[^\n]+: allow$/gmu)?.map((line) => line.trim()),
    ).toEqual([
      '"*": allow',
      "glob: allow",
      "grep: allow",
      "forgejo-mcp_get_issue_by_index: allow",
      "forgejo-mcp_list_issue_comments: allow",
      "forgejo-mcp_get_pull_request_by_index: allow",
    ]);
  });
});

test("only the four reference commands exist and no ledger enters public gates", async () => {
  expect(readdirSync(resolve(root, ".kilo/command")).sort()).toEqual([
    "finish-pr.md",
    "implement-issue.md",
    "loop.md",
    "review-pr.md",
  ]);
  expect(text(".gitignore")).not.toContain(".task_progress.md");
  expect(await publicFiles()).not.toContain(".task_progress.md");
});
