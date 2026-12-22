import {
  AgentWorkflowRunner,
  OmegaRuntime,
  ToolRegistry,
  defineWorkflow,
  inputStep,
  outputStep,
  tool,
  toolStep,
  type JsonObject
} from "@future-agi/omega-core";
import { loadWorkflowCheckpoint, runStage, workflowCheckpointSaver } from "./lib/checkpoint.ts";
import type { Context } from "./lib/context.ts";
import type { Verdict } from "./lib/db.ts";
import { fix } from "./workers/engineer.ts";
import { prepare, reproduce } from "./workers/investigator.ts";
import { openPr, verifyQuality, verifyTests } from "./workers/verifier.ts";

interface Stage {
  id: string;
  worker: "investigator" | "engineer" | "verifier";
  run: (ctx: Context, jobId: string) => Promise<unknown>;
}

const STAGES: readonly Stage[] = [
  { id: "prepare", worker: "investigator", run: prepare },
  { id: "reproduce", worker: "investigator", run: reproduce },
  { id: "fix", worker: "engineer", run: fix },
  { id: "verify_tests", worker: "verifier", run: verifyTests },
  { id: "verify_quality", worker: "verifier", run: verifyQuality },
  { id: "open_pr", worker: "verifier", run: openPr }
];

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** One Omega step per stage, in order. Omega saves a checkpoint after each of them. */
function buildWorkflow(ctx: Context) {
  return defineWorkflow({
    id: "proofshift",
    name: "ProofShift",
    steps: [
      inputStep(),
      ...STAGES.map((stage) => toolStep(stage.id, stage.id, {
        arguments: { jobId: "{{input.jobId}}" },
        retry: { maxAttempts: ctx.config.maxRetries + 1, backoffMs: ctx.config.retryBackoffMs }
      })),
      outputStep("final", { inputFrom: "nodes.open_pr.content" })
    ]
  }).workflow;
}

/** Takes one job from its last checkpoint to a verdict. Never throws for a failed job. */
export async function processJob(ctx: Context, jobId: string): Promise<Verdict> {
  const { store, log } = ctx;
  let lastError = "";

  const tools = new ToolRegistry();
  for (const stage of STAGES) {
    tools.register(tool({
      name: stage.id,
      description: `ProofShift ${stage.worker}: ${stage.id}`,
      inputSchema: { jobId: "string" },
      execute: async (): Promise<JsonObject> => {
        // A verdict ends the job, so the stages after it have nothing to do.
        if (store.verdict(jobId)) return { stage: stage.id, status: "skipped" };
        try {
          log(`[${jobId}] ${stage.worker}: ${stage.id} started`);
          const { reused } = await runStage(store, jobId, stage.id, () => stage.run(ctx, jobId));
          log(`[${jobId}] ${stage.worker}: ${stage.id} ${reused ? "already done, reusing the saved result" : "finished"}`);
          return { stage: stage.id, status: reused ? "reused" : "done" };
        } catch (error) {
          lastError = `${stage.id}: ${message(error)}`;
          log(`[${jobId}] ${stage.worker}: ${stage.id} error: ${message(error)}`);
          throw error;
        }
      }
    }));
  }

  const runner = new AgentWorkflowRunner({
    runtime: new OmegaRuntime({ tools }),
    // Stage results in SQLite already prevent repeated work, so Omega's own tool journal is not needed.
    journal: false,
    onEvent: workflowCheckpointSaver(store, jobId)
  });
  const workflow = buildWorkflow(ctx);
  const checkpoint = loadWorkflowCheckpoint(store, jobId);
  store.setJobStatus(jobId, "running");

  let succeeded = false;
  try {
    const input = { jobId };
    let run;
    if (checkpoint) {
      log(`[${jobId}] resuming after: ${checkpoint.completedNodeIds.join(", ")}`);
      try {
        run = await runner.resume(workflow, { input }, { checkpoint });
      } catch (error) {
        // For example a checkpoint from an older version of the workflow. Stage results still apply.
        log(`[${jobId}] Omega could not use the checkpoint (${message(error)}), continuing from saved stage results`);
      }
    }
    run ??= await runner.run(workflow, { input });
    succeeded = run.status === "succeeded";
    if (!succeeded && !lastError) lastError = `the workflow ended as ${run.status}`;
  } catch (error) {
    lastError = message(error);
  }

  if (!succeeded && !store.verdict(jobId)) {
    store.setVerdict(jobId, "incomplete", `Verification did not finish, so nothing is claimed. ${lastError}`);
  }
  const verdict = store.verdict(jobId);
  if (!verdict) throw new Error(`Job ${jobId} ended without a verdict`);
  store.setJobStatus(jobId, verdict.outcome === "incomplete" ? "failed" : "done");
  log(`[${jobId}] VERDICT ${verdict.outcome}: ${verdict.summary}`);
  return verdict;
}

/** Puts an incomplete job back in the queue. Finished stages keep their results. */
export function requeueIncomplete(ctx: Context, jobId: string): boolean {
  if (ctx.store.verdict(jobId)?.outcome !== "incomplete") return false;
  ctx.store.clearVerdict(jobId);
  ctx.store.setJobStatus(jobId, "queued");
  return true;
}
