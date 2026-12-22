import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig, type Config } from "../src/lib/config.ts";
import { createContext, type Context } from "../src/lib/context.ts";
import { findProgram } from "../src/lib/exec.ts";

export const fixture = (name: string): string => fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url));

const gitProgram = findProgram("git") ?? "git";
export function gitSync(dir: string, ...args: string[]): string {
  return execFileSync(gitProgram, ["-c", "user.name=Target", "-c", "user.email=target@example.com", ...args], { cwd: dir, encoding: "utf8" }).trim();
}

export interface World {
  ctx: Context;
  config: Config;
  stateDir: string;
  remoteDir: string;
  logs: string[];
  server: { gate: string; prs: { title: string; body: string; head: string; base: string; draft: boolean }[]; failSonar: boolean };
  /** How often Tirion was asked for a test or a fix. */
  calls: (kind: "test" | "fix") => number;
  close: () => Promise<void>;
}

/** A real git repo with a real bug, plus local stand-ins for GitHub, SonarQube and Tirion. */
export async function createWorld(mode = "good", options: { failingBaseline?: boolean } = {}): Promise<World> {
  const root = mkdtempSync(join(tmpdir(), "proofshift-test-"));
  const targetDir = join(root, "target");
  const remoteDir = join(root, "remote.git");
  const stateDir = join(root, "state");
  for (const dir of [join(targetDir, "src"), join(targetDir, "test"), stateDir]) mkdirSync(dir, { recursive: true });

  writeFileSync(join(targetDir, "src", "user.mjs"), "export const cityOf = (user) => user.address.city;\n");
  writeFileSync(join(targetDir, "test", "existing.test.mjs"), [
    'import assert from "node:assert";',
    'import { cityOf } from "../src/user.mjs";',
    'assert.equal(cityOf({ address: { city: "Rome" } }), "Rome");',
    ...(options.failingBaseline ? ['throw new Error("already broken");'] : [])
  ].join("\n"));
  writeFileSync(join(targetDir, "run-all.mjs"), 'import { readdirSync } from "node:fs";\nfor (const file of readdirSync("test")) await import(`./test/${file}`);\n');
  gitSync(targetDir, "init", "-q", "-b", "main");
  gitSync(targetDir, "config", "core.autocrlf", "false");
  gitSync(targetDir, "add", ".");
  gitSync(targetDir, "commit", "-q", "-m", "buggy version");
  gitSync(root, "init", "-q", "--bare", remoteDir);

  const state: World["server"] = { gate: "OK", prs: [], failSonar: false };
  const server = createServer((request, response) => {
    let raw = "";
    request.on("data", (chunk) => { raw += chunk; });
    request.on("end", () => {
      const send = (body: unknown, status = 200): void => {
        response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
      };
      const { pathname } = new URL(request.url ?? "/", "http://localhost");
      if (pathname === "/repos/acme/app/issues/7") {
        send({ number: 7, title: "Crash for users without an address", body: "cityOf throws TypeError when address is missing.", html_url: "https://github.test/acme/app/issues/7" });
      } else if (pathname === "/repos/acme/app/pulls" && request.method === "GET") {
        send(state.prs.map((_, index) => ({ html_url: `https://github.test/pr/${index + 1}` })));
      } else if (pathname === "/repos/acme/app/pulls") {
        state.prs.push(JSON.parse(raw));
        send({ html_url: `https://github.test/pr/${state.prs.length}` }, 201);
      } else if (pathname === "/api/ce/task") {
        send(state.failSonar ? { task: { status: "FAILED", errorMessage: "out of disk" } } : { task: { status: "SUCCESS", analysisId: "analysis-1" } });
      } else if (pathname === "/api/qualitygates/project_status") {
        send({ projectStatus: { status: state.gate, conditions: [{ metricKey: "new_bugs", status: state.gate, actualValue: "3", errorThreshold: "0" }] } });
      } else {
        send({ message: `unexpected ${request.method} ${pathname}` }, 404);
      }
    });
  });
  await new Promise<void>((resolve) => { server.listen(0, "127.0.0.1", resolve); });
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const base = loadConfig({
    TARGET_REPO: "acme/app", TARGET_CLONE_URL: targetDir,
    TARGET_INSTALL_COMMAND: "node --version", TARGET_TEST_COMMAND: "node {test}", TARGET_FULL_TEST_COMMAND: "node run-all.mjs",
    TARGET_TEST_SUFFIX: ".test.mjs", SANDBOX: "local", ISSUES: "7",
    TIRION_BIN: process.execPath, TIRION_ARGS: JSON.stringify([fixture("fake-tirion.mjs"), stateDir, mode]),
    SONAR_HOST_URL: url, SONAR_PROJECT_KEY: "acme_app", SONAR_TOKEN: "test-sonar-token",
    GIT_AUTHOR_NAME: "shammazhere", GIT_AUTHOR_EMAIL: "dev@example.com"
  }, root);
  const config: Config = {
    ...base,
    retryBackoffMs: 1,
    github: { apiUrl: url, pushUrl: remoteDir, token: "" },
    sonar: { ...base.sonar, scannerScript: fixture("fake-scanner.mjs"), pollMs: 5 }
  };
  const logs: string[] = [];
  const ctx = createContext(config, (message) => { logs.push(message); });

  return {
    ctx, config, stateDir, remoteDir, logs, server: state,
    calls: (kind) => {
      const file = join(stateDir, "tirion-calls.txt");
      return existsSync(file) ? readFileSync(file, "utf8").split("\n").filter((line) => line === kind).length : 0;
    },
    close: async () => {
      ctx.store.close();
      server.closeAllConnections();
      await new Promise((resolve) => { server.close(resolve); });
      rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    }
  };
}

export function enqueue(world: World): string {
  return world.ctx.store.enqueue("acme/app", 7, "main").job.id;
}
