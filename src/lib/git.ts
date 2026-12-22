import { appendFileSync, mkdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Config } from "./config.ts";
import { childEnv, execOk } from "./exec.ts";

const TIMEOUT_MS = 10 * 60_000;

function gitEnv(token = ""): NodeJS.ProcessEnv {
  const auth = token
    ? {
        // Passed by environment so the token never shows up in a process list or in .git/config.
        GIT_CONFIG_COUNT: "1",
        GIT_CONFIG_KEY_0: "http.https://github.com/.extraheader",
        GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${Buffer.from(`x-access-token:${token}`).toString("base64")}`
      }
    : {};
  return childEnv({ GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never", ...auth });
}

export function git(dir: string, args: string[], token?: string): Promise<string> {
  const safe = ["-c", "core.hooksPath=/dev/null", "-c", "core.quotePath=false", "-c", "commit.gpgSign=false"];
  return execOk("git", [...safe, ...args], { cwd: dir, timeoutMs: TIMEOUT_MS, env: gitEnv(token) });
}

/** A fresh clone at `dir`. Anything already there is one of our own work folders and is replaced. */
export async function cloneAt(source: string, dir: string, ref: string, token?: string): Promise<string> {
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  mkdirSync(dirname(dir), { recursive: true });
  // LF line endings, because the files are used inside a Linux container.
  await git(dirname(dir), ["clone", "--quiet", "--no-hardlinks", "-c", "core.autocrlf=false", "--", source, dir], token);
  // Branch names other than the default exist only as origin/<name> in a new clone.
  const sha = await revParse(dir, `origin/${ref}`).catch(() => revParse(dir, ref));
  await git(dir, ["checkout", "--quiet", "--detach", sha]);
  appendFileSync(join(dir, ".git", "info", "exclude"), "\n.proofshift/\nnode_modules/\n");
  return sha;
}

export async function revParse(dir: string, ref: string): Promise<string> {
  return (await git(dir, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`])).trim();
}

/** Drops every uncommitted change; ignored files such as node_modules stay. */
export async function resetTo(dir: string, sha: string): Promise<void> {
  await git(dir, ["reset", "--quiet", "--hard", sha]);
  await git(dir, ["clean", "-fdq"]);
}

/** All files that differ from `base`, committed or not. */
export async function changedFiles(dir: string, base: string): Promise<string[]> {
  await git(dir, ["add", "--all"]);
  const output = await git(dir, ["diff", "--cached", "--name-only", "--no-renames", "-z", base]);
  return output.split("\0").filter(Boolean);
}

export async function commitAll(dir: string, config: Config, message: string): Promise<string> {
  await git(dir, ["add", "--all"]);
  await git(dir, ["-c", `user.name=${config.author.name}`, "-c", `user.email=${config.author.email}`, "commit", "--quiet", "-m", message]);
  return revParse(dir, "HEAD");
}
