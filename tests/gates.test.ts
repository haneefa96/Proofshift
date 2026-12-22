import { test } from "vitest";
import { processJob, requeueIncomplete } from "../src/workflow.ts";
import { createWorld, enqueue } from "./harness.ts";

test.concurrent("no PR when the quality gate fails", async ({ expect, onTestFinished }) => {
  const world = await createWorld();
  onTestFinished(() => world.close());
  world.server.gate = "ERROR";
  const verdict = await processJob(world.ctx, enqueue(world));
  expect(verdict.outcome).toBe("gate_failed");
  expect(verdict.summary).toContain("new_bugs is 3 (limit 0)");
  expect(world.server.prs).toHaveLength(0);
});

test.concurrent("no PR when Sonar computed no gate, and a retry reuses the finished stages", async ({ expect, onTestFinished }) => {
  const world = await createWorld();
  onTestFinished(() => world.close());
  world.server.gate = "NONE";
  const jobId = enqueue(world);
  expect((await processJob(world.ctx, jobId)).outcome).toBe("incomplete");
  expect(world.server.prs).toHaveLength(0);
  expect(world.ctx.store.job(jobId).status).toBe("failed");

  world.server.gate = "OK";
  expect(requeueIncomplete(world.ctx, jobId)).toBe(true);
  expect((await processJob(world.ctx, jobId)).outcome).toBe("verified");
  expect([world.calls("test"), world.calls("fix")]).toEqual([1, 1]);
});

test.concurrent("a failed Sonar analysis leaves the job incomplete", async ({ expect, onTestFinished }) => {
  const world = await createWorld();
  onTestFinished(() => world.close());
  world.server.failSonar = true;
  const verdict = await processJob(world.ctx, enqueue(world));
  expect(verdict.outcome).toBe("incomplete");
  expect(verdict.summary).toContain("out of disk");
  expect(world.server.prs).toHaveLength(0);
});

test.concurrent("a fix that edits the test is rejected", async ({ expect, onTestFinished }) => {
  const world = await createWorld("edits-test");
  onTestFinished(() => world.close());
  const verdict = await processJob(world.ctx, enqueue(world));
  expect(verdict.outcome).toBe("fix_failed");
  expect(verdict.summary).toContain("may not change these files");
  expect(world.calls("fix")).toBe(3);
  expect(world.server.prs).toHaveLength(0);
});

test.concurrent("a fix that breaks other tests is rejected and retried", async ({ expect, onTestFinished }) => {
  const world = await createWorld("wrong-fix-first");
  onTestFinished(() => world.close());
  expect((await processJob(world.ctx, enqueue(world))).outcome).toBe("verified");
  expect(world.calls("fix")).toBe(2);
});

test.concurrent("a suite that was already failing blocks the PR and is mentioned", async ({ expect, onTestFinished }) => {
  const world = await createWorld("good", { failingBaseline: true });
  onTestFinished(() => world.close());
  const verdict = await processJob(world.ctx, enqueue(world));
  expect(verdict.outcome).toBe("fix_failed");
  expect(verdict.summary).toContain("already failing before any change");
});
