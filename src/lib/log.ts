import { appendFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { redact } from "./exec.ts";

export type Log = (message: string) => void;

/** Appends timestamped lines synchronously, so a killed process loses nothing it already logged. */
export function createLog(filePath?: string, echo = true): Log {
  if (filePath) mkdirSync(dirname(filePath), { recursive: true });
  return (message) => {
    const line = `${new Date().toISOString()} ${redact(message)}`;
    if (filePath) appendFileSync(filePath, `${line}\n`);
    if (echo) console.log(line);
  };
}
