import { join } from "node:path";
import type { Config } from "./config.ts";
import { Store } from "./db.ts";
import type { ExecResult } from "./exec.ts";
import { GitHub } from "./github.ts";
import type { Log } from "./log.ts";
import { Sandbox } from "./sandbox.ts";

/** Everything a worker needs. */
export interface Context {
  config: Config;
  store: Store;
  github: GitHub;
  sandbox: Sandbox;
  log: Log;
}

export function createContext(config: Config, log: Log): Context {
  return { config, store: new Store(config), github: new GitHub(config), sandbox: new Sandbox(config), log };
}

export const repoDir = (ctx: Context, jobId: string): string => join(ctx.config.workDir, jobId, "repo");
export const verifyDir = (ctx: Context, jobId: string): string => join(ctx.config.workDir, jobId, "verify");
export const fixBranch = (jobId: string): string => `proofshift/${jobId}`;

export const passed = (run: ExecResult): boolean => !run.timedOut && run.exitCode === 0;

/** Saves one test run, with its complete output as a file. */
export function saveTestRun(ctx: Context, jobId: string, stage: string, kind: string, key: string, run: ExecResult, extra: Record<string, unknown> = {}): void {
  ctx.store.saveEvidence({
    jobId, stage, kind, key,
    data: {
      passed: passed(run), exitCode: run.exitCode, timedOut: run.timedOut, durationMs: run.durationMs,
      sandbox: ctx.sandbox.description, ...extra
    },
    file: { name: `${key}.log`, content: run.output }
  });
}
