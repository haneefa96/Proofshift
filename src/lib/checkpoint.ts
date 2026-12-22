import type { AgentWorkflowCheckpoint, AgentWorkflowStreamEvent } from "@future-agi/omega-core";
import type { Store } from "./db.ts";

/*
 * Two layers, both written to SQLite before the next stage may start:
 *
 *  1. The Omega workflow checkpoint (cookbook 39). Omega awaits the event handler after every
 *     superstep, so a resumed workflow starts at the first unfinished step.
 *  2. A per-stage result. It covers the gap between a stage finishing and Omega's checkpoint:
 *     if the process dies there, the stage's saved result is returned and its work is not repeated.
 */
const WORKFLOW_KEY = "omega:workflow";
const stageKey = (stage: string): string => `stage:${stage}`;

export function workflowCheckpointSaver(store: Store, jobId: string) {
  return (event: AgentWorkflowStreamEvent): void => {
    if (event.kind !== "workflow.checkpointed" || !event.checkpoint) return;
    store.saveCheckpoint(jobId, WORKFLOW_KEY, event.checkpoint);
  };
}

export function loadWorkflowCheckpoint(store: Store, jobId: string): AgentWorkflowCheckpoint | undefined {
  return store.loadCheckpoint<AgentWorkflowCheckpoint>(jobId, WORKFLOW_KEY);
}

/** Runs `work` once per job. Later calls return the saved result. */
export async function runStage<T>(
  store: Store,
  jobId: string,
  stage: string,
  work: () => Promise<T>
): Promise<{ result: T; reused: boolean }> {
  const saved = store.loadCheckpoint<{ result: T }>(jobId, stageKey(stage));
  if (saved) return { result: saved.result, reused: true };
  const result = await work();
  store.saveCheckpoint(jobId, stageKey(stage), { result });
  return { result, reused: false };
}

/** The result of a stage that must already have finished. */
export function stageResult<T>(store: Store, jobId: string, stage: string): T {
  const saved = store.loadCheckpoint<{ result: T }>(jobId, stageKey(stage));
  if (!saved) throw new Error(`Stage ${stage} has no saved result for ${jobId}`);
  return saved.result;
}
