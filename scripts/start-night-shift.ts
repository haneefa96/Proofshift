import { join, relative } from "node:path";
import { loadConfigFromDisk } from "../src/lib/config.ts";
import { createContext } from "../src/lib/context.ts";
import { createLog } from "../src/lib/log.ts";
import { runDoctor } from "../src/doctor.ts";
import { runShift } from "../src/shift.ts";

const config = loadConfigFromDisk();
const runId = `shift-${new Date().toISOString().replace(/[:.]/g, "-")}`;
const logPath = join(config.runsDir, `${runId}.log`);
const log = createLog(logPath);

// Finding a missing token now is better than finding it at 3 a.m.
if (!(await runDoctor(config, log))) {
  log("[shift] not started: fix the problems above first");
  process.exit(1);
}

const ctx = createContext(config, log);
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    log(`[shift] ${signal} received. Unfinished work resumes on the next start.`);
    ctx.store.endRun(runId, "stopped");
    process.exit(130);
  });
}

try {
  await runShift(ctx, runId, relative(config.rootDir, logPath).replaceAll("\\", "/"));
} catch {
  process.exitCode = 1; // Already logged.
} finally {
  ctx.store.close();
}
