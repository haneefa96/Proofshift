import { join } from "node:path";
import { runDoctor } from "./doctor.ts";
import { loadConfigFromDisk, parseIssues } from "./lib/config.ts";
import { createContext, type Context } from "./lib/context.ts";
import { cloneAt } from "./lib/git.ts";
import { createLog } from "./lib/log.ts";
import { runQualityGate } from "./lib/sonar.ts";
import { processJob, requeueIncomplete } from "./workflow.ts";

const USAGE = `ProofShift: No Proof. No Ticket.

  npm run cli -- doctor           check tools, tokens and settings
  npm run cli -- run <issue>      take one issue to a verdict, or resume it
  npm run cli -- retry <issue>    continue an issue whose verdict is "incomplete"
  npm run cli -- status           list jobs and verdicts
  npm run cli -- baseline-scan    analyse the unfixed code once, so SonarQube can judge a fix
  npm start                       start the night shift`;

function issueArgument(value: string | undefined): number {
  const [issue] = parseIssues(value ?? "");
  if (!issue) throw new Error("Give an issue number, for example: npm run cli -- run 209");
  return issue;
}

/** One job at a time: a second process on the same job would share its work folder. */
function assertNoShift(ctx: Context): void {
  const active = ctx.store.activeRun();
  if (!active) return;
  try {
    process.kill(active.pid, 0);
  } catch {
    return; // That shift is gone.
  }
  throw new Error(`Shift ${active.id} is running (pid ${active.pid}). Stop it first.`);
}

async function main(command: string | undefined, argument: string | undefined): Promise<void> {
  if (!command || command === "help") {
    console.log(USAGE);
    return;
  }
  const config = loadConfigFromDisk();
  const log = createLog(command === "run" || command === "retry" ? join(config.runsDir, `manual-issue-${issueArgument(argument)}.log`) : undefined);
  if (command === "doctor") {
    if (!(await runDoctor(config, log))) process.exitCode = 1;
    return;
  }

  const ctx = createContext(config, log);
  try {
    if (command === "status") {
      const rows = ctx.store.db.prepare(
        "SELECT j.id AS job, j.status, v.outcome, v.pr_url AS pr, v.summary FROM jobs j LEFT JOIN verdicts v ON v.job_id = j.id ORDER BY j.created_at"
      ).all();
      if (rows.length === 0) console.log("No jobs yet.");
      for (const row of rows) console.log(`${row.job}  ${row.status}  ${row.outcome ?? "-"}  ${row.pr ?? ""}\n    ${row.summary ?? ""}`);
    } else if (command === "run") {
      assertNoShift(ctx);
      const { job } = ctx.store.enqueue(config.target.issueRepo, issueArgument(argument), config.target.ref || config.target.baseBranch);
      const verdict = ctx.store.verdict(job.id);
      if (verdict) console.log(`${job.id} already has a verdict: ${verdict.outcome}. ${verdict.summary}`);
      else await processJob(ctx, job.id);
    } else if (command === "retry") {
      assertNoShift(ctx);
      const jobs = ctx.store.jobsForIssue(issueArgument(argument)).filter((job) => requeueIncomplete(ctx, job.id));
      if (jobs.length === 0) console.log("Nothing to retry: this issue has no incomplete job.");
      for (const job of jobs) await processJob(ctx, job.id);
    } else if (command === "baseline-scan") {
      const dir = join(config.workDir, "baseline");
      const sha = await cloneAt(config.target.cloneUrl, dir, config.target.ref || config.target.baseBranch, config.github.token);
      const gate = await runQualityGate(config, dir);
      console.log(`Analysed ${sha.slice(0, 10)}, gate ${gate.status}: ${gate.dashboardUrl}`);
    } else {
      throw new Error(`Unknown command "${command}"\n\n${USAGE}`);
    }
  } finally {
    ctx.store.close();
  }
}

try {
  await main(process.argv[2], process.argv[3]);
} catch (error) {
  console.error((error as Error).message);
  process.exitCode = 1;
}
