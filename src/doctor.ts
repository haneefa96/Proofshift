import { existsSync } from "node:fs";
import type { Config } from "./lib/config.ts";
import { exec, findProgram } from "./lib/exec.ts";
import type { Log } from "./lib/log.ts";

interface Check {
  name: string;
  run: () => Promise<string>;
}

async function getJson(url: string, token: string): Promise<Record<string, unknown>> {
  const response = await fetch(url, {
    headers: { "user-agent": "proofshift", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    signal: AbortSignal.timeout(20_000)
  });
  if (!response.ok) throw new Error(`${new URL(url).pathname} answered ${response.status}`);
  return (await response.json()) as Record<string, unknown>;
}

function need(value: string, key: string): void {
  if (!value) throw new Error(`${key} is not set in .env`);
}

/** Checks everything a shift depends on and reports each result. Changes nothing. */
export async function runDoctor(config: Config, log: Log): Promise<boolean> {
  const checks: Check[] = [
    { name: "git", run: async () => findProgram("git") ?? Promise.reject(new Error("git not found on PATH")) },
    { name: "tirion", run: async () => findProgram(config.tirion.bin) ?? Promise.reject(new Error(`${config.tirion.bin} not found on PATH`)) },
    {
      name: "sandbox",
      run: async () => {
        if (config.sandbox.mode === "local") return "local, NOT isolated. Use docker for the real run";
        if (!findProgram("docker")) throw new Error("docker not found on PATH");
        const result = await exec("docker", ["info", "--format", "{{.OSType}}"], { cwd: config.rootDir, timeoutMs: 30_000 });
        if (result.exitCode !== 0) throw new Error("Docker is installed but not running");
        if (!result.output.includes("linux")) throw new Error("Docker must use Linux containers");
        return "docker is running";
      }
    },
    {
      name: "commit author",
      run: async () => {
        need(config.author.name, "GIT_AUTHOR_NAME");
        need(config.author.email, "GIT_AUTHOR_EMAIL");
        return `${config.author.name} <${config.author.email}>`;
      }
    },
    {
      name: "github",
      run: async () => {
        need(config.github.token, "GITHUB_TOKEN");
        const repo = await getJson(`${config.github.apiUrl}/repos/${config.target.repo}`, config.github.token);
        if (!(repo.permissions as { push?: boolean } | undefined)?.push) throw new Error(`the token cannot push to ${config.target.repo}`);
        await getJson(`${config.github.apiUrl}/repos/${config.target.repo}/branches/${encodeURIComponent(config.target.baseBranch)}`, config.github.token);
        return `${config.target.repo}, base ${config.target.baseBranch}`;
      }
    },
    {
      name: "sonarqube",
      run: async () => {
        need(config.sonar.token, "SONAR_TOKEN");
        need(config.sonar.projectKey, "SONAR_PROJECT_KEY");
        if (!existsSync(config.sonar.scannerScript)) throw new Error("the scanner is missing, run npm install");
        const query = new URLSearchParams({ component: config.sonar.projectKey });
        await getJson(`${config.sonar.hostUrl}/api/components/show?${query}`, config.sonar.token);
        return config.sonar.projectKey;
      }
    },
    {
      name: "work queue",
      run: async () => {
        if (config.queue.issues.length === 0 && !config.queue.label) throw new Error("set ISSUES or ISSUE_LABEL");
        return `issues ${config.queue.issues.join(", ") || "none"}, label ${config.queue.label || "none"}`;
      }
    }
  ];
  const results = await Promise.all(checks.map(async (check) => {
    try {
      return { ok: true, line: `ok    ${check.name}: ${await check.run()}` };
    } catch (error) {
      return { ok: false, line: `FAIL  ${check.name}: ${(error as Error).message}` };
    }
  }));
  for (const result of results) log(`[doctor] ${result.line}`);
  return results.every((result) => result.ok);
}
