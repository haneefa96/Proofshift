import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "vitest";
import { processJob } from "../src/workflow.ts";
import { createWorld, enqueue, gitSync } from "./harness.ts";

test.concurrent("a real bug goes from issue to a draft PR with evidence", async ({ expect, onTestFinished }) => {
  const world = await createWorld();
  onTestFinished(() => world.close());
  const jobId = enqueue(world);
  const verdict = await processJob(world.ctx, jobId);

  expect(verdict).toMatchObject({ outcome: "verified", prUrl: "https://github.test/pr/1" });
  expect(world.server.prs).toHaveLength(1);
  expect(world.server.prs[0]).toMatchObject({ draft: true, base: "main", head: `proofshift/${jobId}` });
  expect(world.server.prs[0]?.body).toContain("TypeError");

  const { store } = world.ctx;
  const runs = store.evidence(jobId, "reproduction_run");
  expect(runs.map((run) => run.data.passed)).toEqual([false, false, false]);
  for (const row of store.evidence(jobId)) if (row.filePath) expect(existsSync(join(world.config.rootDir, row.filePath))).toBe(true);
  expect(store.evidence(jobId, "quality_gate")[0]?.data).toMatchObject({ passed: true, status: "OK" });
  expect(store.job(jobId).status).toBe("done");

  const log = gitSync(world.remoteDir, "log", "--format=%an|%cn|%s", `proofshift/${jobId}`).split("\n");
  expect(log.slice(0, 2)).toEqual(["shammazhere|shammazhere|fix: resolve issue 7", "shammazhere|shammazhere|test: reproduce issue 7"]);
});

test.concurrent("a bug that cannot be reproduced is reported as such, with no fix and no PR", async ({ expect, onTestFinished }) => {
  const world = await createWorld("cannot-reproduce");
  onTestFinished(() => world.close());
  const verdict = await processJob(world.ctx, enqueue(world));
  expect(verdict.outcome).toBe("not_reproduced");
  expect(world.calls("test")).toBe(3);
  expect(world.calls("fix")).toBe(0);
  expect(world.server.prs).toHaveLength(0);
});

test.concurrent("source changes made while writing the test are thrown away", async ({ expect, onTestFinished }) => {
  const world = await createWorld("touches-source");
  onTestFinished(() => world.close());
  const jobId = enqueue(world);
  expect((await processJob(world.ctx, jobId)).outcome).toBe("verified");
  expect(world.ctx.store.evidence(jobId, "tirion_session")[0]?.data.discardedFiles).toEqual(["src/user.mjs"]);
});

test.concurrent("a commit made by the agent is replaced by one from the configured author", async ({ expect, onTestFinished }) => {
  const world = await createWorld("commits-itself");
  onTestFinished(() => world.close());
  const jobId = enqueue(world);
  expect((await processJob(world.ctx, jobId)).outcome).toBe("verified");
  expect(gitSync(world.remoteDir, "log", "--format=%an %s", `proofshift/${jobId}`)).not.toContain("obot");
});

test.concurrent("a rejected test is retried with the reason", async ({ expect, onTestFinished }) => {
  const world = await createWorld("broken-test-first");
  onTestFinished(() => world.close());
  expect((await processJob(world.ctx, enqueue(world))).outcome).toBe("verified");
  expect(world.calls("test")).toBe(2);
  expect(readFileSync(join(world.stateDir, "test-task-2.md"), "utf8")).toContain("The test is broken");
});
