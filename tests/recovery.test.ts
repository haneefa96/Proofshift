import { spawn } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { test } from "vitest";
import { loadWorkflowCheckpoint } from "../src/lib/checkpoint.ts";
import { processJob } from "../src/workflow.ts";
import { runShift } from "../src/shift.ts";
import { createWorld, enqueue, fixture, type World } from "./harness.ts";

/** Runs the job in a child process and kills it while Tirion is writing the fix. */
async function killDuringFix(world: World, jobId: string): Promise<void> {
  writeFileSync(join(world.stateDir, "hang"), "");
  const configFile = join(world.stateDir, "config.json");
  writeFileSync(configFile, JSON.stringify(world.config));
  const child = spawn(process.execPath, [fixture("run-job.ts"), configFile, jobId], { stdio: "ignore" });
  const exited = new Promise((resolve) => { child.once("exit", resolve); });
  const marker = join(world.stateDir, "hanging");
  for (const started = Date.now(); !existsSync(marker) || !readFileSync(marker, "utf8"); await sleep(25)) {
    if (child.exitCode !== null || Date.now() - started > 60_000) throw new Error("the child never reached the fix");
  }
  child.kill("SIGKILL");
  await exited;
  try {
    // Windows ends Tirion together with its parent. Elsewhere it is still running.
    process.kill(Number(readFileSync(marker, "utf8")), "SIGKILL");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
  }
  rmSync(join(world.stateDir, "hang"));
}

test.concurrent("after a kill the job continues without repeating finished work", async ({ expect, onTestFinished }) => {
  const world = await createWorld();
  onTestFinished(() => world.close());
  const jobId = enqueue(world);
  await killDuringFix(world, jobId);

  const { store } = world.ctx;
  expect(store.job(jobId).status).toBe("running");
  expect(store.verdict(jobId)).toBeUndefined();
  expect(loadWorkflowCheckpoint(store, jobId)?.nextNodeIds).toEqual(["fix"]);
  const evidenceBefore = store.db.prepare("SELECT key, created_at FROM evidence WHERE job_id = ? ORDER BY id").all(jobId);

  expect((await processJob(world.ctx, jobId)).outcome).toBe("verified");
  expect(world.calls("test")).toBe(1);
  expect(world.logs.some((line) => line.includes("prepare started") || line.includes("reproduce started"))).toBe(false);
  const evidenceAfter = store.db.prepare("SELECT key, created_at FROM evidence WHERE job_id = ? ORDER BY id").all(jobId);
  expect(evidenceAfter.slice(0, evidenceBefore.length)).toEqual(evidenceBefore);
  expect(world.server.prs).toHaveLength(1);
});

test.concurrent("a stage saved just before a crash is not repeated, even if Omega's checkpoint is older", async ({ expect, onTestFinished }) => {
  const world = await createWorld();
  onTestFinished(() => world.close());
  const jobId = enqueue(world);
  await processJob(world.ctx, jobId);
  const { store } = world.ctx;
  store.db.prepare("DELETE FROM checkpoints WHERE job_id = ? AND key = 'omega:workflow'").run(jobId);
  store.clearVerdict(jobId);
  store.db.prepare("DELETE FROM checkpoints WHERE job_id = ? AND key = 'stage:open_pr'").run(jobId);

  expect((await processJob(world.ctx, jobId)).outcome).toBe("verified");
  expect([world.calls("test"), world.calls("fix")]).toEqual([1, 1]);
  expect(world.server.prs).toHaveLength(1);
});

test.concurrent("a new shift marks the dead one as interrupted and finishes its job", async ({ expect, onTestFinished }) => {
  const world = await createWorld();
  onTestFinished(() => world.close());
  const { store } = world.ctx;
  const jobId = enqueue(world);
  await killDuringFix(world, jobId);
  store.startRun("shift-old", "runs/old.log", null);
  store.db.prepare("UPDATE runs SET pid = 999999999 WHERE id = 'shift-old'").run();

  world.config.queue.shiftHours = 20 / 3600;
  world.config.queue.pollMinutes = 1 / 60;
  await runShift(world.ctx, "shift-new", "runs/new.log");
  expect(store.verdict(jobId)?.outcome).toBe("verified");
  const runs = store.db.prepare("SELECT id, status, resumed_from FROM runs ORDER BY id").all().map((row) => ({ ...row }));
  expect(runs).toEqual([
    { id: "shift-new", status: "finished", resumed_from: "shift-old" },
    { id: "shift-old", status: "interrupted", resumed_from: null }
  ]);
});
