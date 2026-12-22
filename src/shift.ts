import { setTimeout as sleep } from "node:timers/promises";
import type { Context } from "./lib/context.ts";
import { processJob } from "./workflow.ts";

const HEARTBEAT_MS = 60_000;
const HEARTBEATS_PER_LOG = 5;

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** Adds the configured issues and, if a label is set, the open issues that carry it. */
export async function enqueueIssues(ctx: Context): Promise<number> {
  const { config, store, log } = ctx;
  const issues = new Set(config.queue.issues);
  if (config.queue.label) {
    try {
      for (const number of await ctx.github.openIssuesWithLabel(config.queue.label)) issues.add(number);
    } catch (error) {
      // A GitHub outage must not end the night. The next poll tries again.
      log(`[shift] could not list issues: ${(error as Error).message}`);
    }
  }
  let added = 0;
  for (const number of issues) {
    const { job, created } = store.enqueue(config.target.issueRepo, number, config.target.ref || config.target.baseBranch);
    if (created) {
      added++;
      log(`[shift] queued ${job.id}`);
    }
  }
  return added;
}

/**
 * Works through the queue until the shift is over, then stops taking new jobs.
 * Jobs that a crash left unfinished come first and continue from their checkpoints.
 */
export async function runShift(ctx: Context, runId: string, logPath: string): Promise<void> {
  const { config, store, log } = ctx;
  const previous = store.activeRun();
  if (previous) {
    if (previous.pid !== process.pid && isAlive(previous.pid)) {
      throw new Error(`Another shift is running (${previous.id}, pid ${previous.pid})`);
    }
    store.endRun(previous.id, "interrupted");
  }
  store.startRun(runId, logPath, previous?.id ?? null);
  const started = Date.now();
  const ends = started + config.queue.shiftHours * 3_600_000;
  const hours = (): string => ((Date.now() - started) / 3_600_000).toFixed(2);
  log(`[shift] ${runId} started for ${config.queue.shiftHours} h, sandbox: ${ctx.sandbox.description}`);
  if (previous) log(`[shift] ${previous.id} was interrupted, resuming its work`);

  let current = "idle";
  let beats = 0;
  const heartbeat = setInterval(() => {
    store.heartbeat(runId);
    if (++beats % HEARTBEATS_PER_LOG === 0) log(`[shift] heartbeat: ${hours()} h, ${current}`);
  }, HEARTBEAT_MS);

  try {
    while (true) {
      await enqueueIssues(ctx);
      for (let job = store.pendingJobs()[0]; job && Date.now() < ends; job = store.pendingJobs()[0]) {
        current = `working on ${job.id}`;
        await processJob(ctx, job.id);
      }
      current = "idle";
      const left = ends - Date.now();
      if (left <= 0) break;
      await sleep(Math.min(left, config.queue.pollMinutes * 60_000));
    }
    store.endRun(runId, "finished");
    log(`[shift] ${runId} finished after ${hours()} h`);
  } catch (error) {
    store.endRun(runId, "stopped");
    log(`[shift] ${runId} stopped after ${hours()} h: ${(error as Error).message}`);
    throw error;
  } finally {
    clearInterval(heartbeat);
  }
}
