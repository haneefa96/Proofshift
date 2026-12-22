// Runs one job in its own process, so a test can kill it. usage: node run-job.ts <config.json> <jobId>
import { readFileSync } from "node:fs";
import type { Config } from "../../src/lib/config.ts";
import { createContext } from "../../src/lib/context.ts";
import { createLog } from "../../src/lib/log.ts";
import { processJob } from "../../src/workflow.ts";

const [configFile, jobId] = process.argv.slice(2);
if (!configFile || !jobId) throw new Error("usage: run-job.ts <config.json> <jobId>");
const config = JSON.parse(readFileSync(configFile, "utf8")) as Config;
await processJob(createContext(config, createLog()), jobId);
