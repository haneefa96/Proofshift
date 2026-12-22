import { readFileSync } from "node:fs";
import { join } from "node:path";
import { protectedChanges } from "../lib/analysis.ts";
import { stageResult } from "../lib/checkpoint.ts";
import { passed, repoDir, saveTestRun, verifyDir, type Context } from "../lib/context.ts";
import { sha256 } from "../lib/db.ts";
import { cloneAt, git, revParse } from "../lib/git.ts";
import { runQualityGate, type GateResult } from "../lib/sonar.ts";
import type { FixResult } from "./engineer.ts";
import { REPRODUCTION_RUNS, type FailingTest, type Prepared, type ReproduceResult } from "./investigator.ts";

export interface VerifyResult {
  passed: boolean;
  commit: string;
}

function inputs(ctx: Context, jobId: string): { prepared: Prepared; test: FailingTest; signature: string; fix: FixResult; fixSha: string } {
  const prepared = stageResult<Prepared>(ctx.store, jobId, "prepare");
  const reproduction = stageResult<ReproduceResult>(ctx.store, jobId, "reproduce");
  const fix = stageResult<FixResult>(ctx.store, jobId, "fix");
  if (!reproduction.test || !fix.fixSha) throw new Error("The verifier needs a failing test and a fix");
  return { prepared, test: reproduction.test, signature: reproduction.signature, fix, fixSha: fix.fixSha };
}

/** Stage 4: test the fix in a new clone with a new install. Nothing from the engineer's folder is trusted. */
export async function verifyTests(ctx: Context, jobId: string): Promise<VerifyResult> {
  const { store, log } = ctx;
  const { prepared, test, fixSha } = inputs(ctx, jobId);
  const dir = verifyDir(ctx, jobId);
  await cloneAt(repoDir(ctx, jobId), dir, fixSha);

  const fail = (reason: string): VerifyResult => {
    log(`[${jobId}] verifier: ${reason}`);
    store.setVerdict(jobId, "fix_failed", `Independent verification failed. ${reason}`);
    return { passed: false, commit: fixSha };
  };

  if (sha256(readFileSync(join(dir, test.path))) !== test.sha256) return fail("The failing test is not the one that proved the bug.");
  const changed = (await git(dir, ["diff", "--name-only", "--no-renames", "-z", prepared.baseSha, fixSha])).split("\0").filter(Boolean);
  const forbidden = protectedChanges(changed.filter((file) => file !== test.path));
  if (forbidden.length > 0) return fail(`The fix changes protected files: ${forbidden.join(", ")}`);

  log(`[${jobId}] verifier: testing ${fixSha.slice(0, 10)} in a clean clone`);
  await ctx.sandbox.install(dir);
  const target = await ctx.sandbox.runTest(dir, test.path);
  saveTestRun(ctx, jobId, "verify_tests", "verification_run", "verify-target", target, { scope: "failing_test", commit: fixSha });
  const suite = await ctx.sandbox.runFullSuite(dir);
  saveTestRun(ctx, jobId, "verify_tests", "verification_run", "verify-suite", suite, { scope: "full_suite", commit: fixSha });
  if (!passed(target)) return fail("The failing test still fails in a clean clone.");
  if (!passed(suite)) return fail("The full test suite fails in a clean clone.");
  log(`[${jobId}] verifier: the failing test and the full suite pass`);
  return { passed: true, commit: fixSha };
}

/** Stage 5: the real SonarQube quality gate for the same commit. */
export async function verifyQuality(ctx: Context, jobId: string): Promise<GateResult & { commit: string }> {
  const { store, log } = ctx;
  const { fix, fixSha } = inputs(ctx, jobId);
  const dir = verifyDir(ctx, jobId);
  if ((await revParse(dir, "HEAD")) !== fixSha) throw new Error("The verification folder is not at the fix commit");
  log(`[${jobId}] verifier: running the SonarQube analysis`);
  const gate = await runQualityGate(ctx.config, dir, fix.branch);
  store.saveEvidence({
    jobId, stage: "verify_quality", kind: "quality_gate", key: "quality-gate",
    data: { passed: gate.status === "OK", commit: fixSha, ...gate }
  });
  log(`[${jobId}] verifier: quality gate ${gate.status}`);
  if (gate.status === "NONE") {
    // Not a pass and not a failure. Throwing marks the job incomplete, so it can be retried.
    throw new Error("SonarQube did not compute a quality gate. The project needs a baseline first: npm run cli -- baseline-scan");
  }
  if (gate.status !== "OK") {
    const failed = gate.conditions.filter((item) => item.status === "ERROR").map((item) => `${item.metric} is ${item.actual} (limit ${item.threshold})`);
    store.setVerdict(jobId, "gate_failed", `The tests pass, but the SonarQube quality gate is ${gate.status}. ${failed.join("; ")}`.trim());
  }
  return { ...gate, commit: fixSha };
}

/** Stage 6: push the branch and open a draft PR. Re-checks both gates from saved results first. */
export async function openPr(ctx: Context, jobId: string): Promise<{ prUrl: string }> {
  const { config, store, log } = ctx;
  const { prepared, test, signature, fix, fixSha } = inputs(ctx, jobId);
  const tests = stageResult<VerifyResult>(store, jobId, "verify_tests");
  const gate = stageResult<GateResult & { commit: string }>(store, jobId, "verify_quality");
  if (!tests.passed || tests.commit !== fixSha) throw new Error("Refusing to open a PR: the tests did not pass for this commit");
  if (gate.status !== "OK" || gate.commit !== fixSha) throw new Error("Refusing to open a PR: the quality gate did not pass for this commit");

  const issueRepo = store.job(jobId).issueRepo;
  // A plain reference would post a notice on the other project's issue, so it is kept as code.
  const reference = issueRepo === config.target.repo ? `#${prepared.issue.number}` : `\`${issueRepo} issue ${prepared.issue.number}\``;
  const body = `Candidate fix for ${reference}, prepared by ProofShift. **A human must review and merge this.**

## Evidence

| Check | Result |
| --- | --- |
| Reproduced on \`${prepared.baseSha.slice(0, 10)}\` | failed ${REPRODUCTION_RUNS} of ${REPRODUCTION_RUNS} runs with the same error |
| Failing test after the fix | passes in a clean clone |
| Full test suite after the fix | passes in a clean clone |
| SonarQube quality gate | ${gate.status} ([analysis](${gate.dashboardUrl})) |
| Test environment | ${ctx.sandbox.description} |

Error before the fix:

\`\`\`text
${signature.replaceAll("```", "'''")}
\`\`\`

Test: \`${test.path}\`
Changed: ${fix.files.map((file) => `\`${file}\``).join(", ")}
`;

  await ctx.github.pushBranch(repoDir(ctx, jobId), fixSha, fix.branch);
  const prUrl = await ctx.github.openDraftPr(fix.branch, `fix: resolve issue ${prepared.issue.number}`, body);
  store.saveEvidence({ jobId, stage: "open_pr", kind: "pull_request", key: "pull-request", data: { url: prUrl, branch: fix.branch, commit: fixSha, draft: true } });
  store.setVerdict(jobId, "verified", "Reproduced, fixed, and passed both the tests and the SonarQube quality gate. Waiting for human review.", prUrl);
  log(`[${jobId}] verifier: draft PR ready for review: ${prUrl}`);
  return { prUrl };
}
