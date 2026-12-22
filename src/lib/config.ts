import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export interface Config {
  rootDir: string;
  dbPath: string;
  workDir: string;
  evidenceDir: string;
  runsDir: string;
  target: {
    repo: string;
    issueRepo: string;
    cloneUrl: string;
    baseBranch: string;
    ref: string;
    installCommand: string;
    testCommand: string;
    fullTestCommand: string;
    testDir: string;
    testSuffix: string;
  };
  queue: { issues: number[]; label: string; shiftHours: number; pollMinutes: number };
  tirion: { bin: string; args: string[]; timeoutMs: number };
  sandbox: { mode: "docker" | "local"; image: string; timeoutMs: number };
  sonar: { hostUrl: string; organization: string; projectKey: string; token: string; analysis: "branch" | "main"; scannerScript: string; pollMs: number };
  github: { apiUrl: string; pushUrl: string; token: string };
  author: { name: string; email: string };
  /** Retries after the first attempt. The spec caps this at 2. */
  maxRetries: number;
  retryBackoffMs: number;
}

type Env = Record<string, string | undefined>;

function positive(env: Env, key: string, fallback: number): number {
  const raw = env[key]?.trim();
  const value = raw ? Number(raw) : fallback;
  if (!Number.isFinite(value) || value <= 0) throw new Error(`${key} must be a positive number, got "${raw}"`);
  return value;
}

function repoName(key: string, value: string): string {
  if (!/^[\w.-]+\/[\w.-]+$/.test(value)) throw new Error(`${key} must look like owner/name, got "${value}"`);
  return value;
}

function stringArray(key: string, raw: string): string[] {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    throw new Error(`${key} must be a JSON array of strings`);
  }
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    throw new Error(`${key} must be a JSON array of strings`);
  }
  return value as string[];
}

export function parseIssues(raw: string): number[] {
  const parts = raw.split(",").map((part) => part.trim().replace(/^#/, "")).filter(Boolean);
  return [...new Set(parts.map((part) => {
    const value = Number(part);
    if (!Number.isInteger(value) || value <= 0) throw new Error(`"${part}" is not an issue number`);
    return value;
  }))];
}

export function loadConfig(env: Env = process.env, rootDir = process.cwd()): Config {
  const root = resolve(rootDir);
  const text = (key: string, fallback = ""): string => env[key]?.trim() || fallback;

  const repo = repoName("TARGET_REPO", text("TARGET_REPO"));
  const testCommand = text("TARGET_TEST_COMMAND", "npx vitest run {test}");
  if (!testCommand.includes("{test}")) throw new Error("TARGET_TEST_COMMAND must contain {test}");
  const mode = text("SANDBOX", "docker");
  if (mode !== "docker" && mode !== "local") throw new Error(`SANDBOX must be docker or local, got "${mode}"`);
  const analysis = text("SONAR_ANALYSIS", "branch");
  if (analysis !== "branch" && analysis !== "main") throw new Error(`SONAR_ANALYSIS must be branch or main, got "${analysis}"`);
  const testDir = text("TARGET_TEST_DIR", "test").replaceAll("\\", "/").replace(/\/+$/, "");
  const testSuffix = text("TARGET_TEST_SUFFIX", ".test.ts");
  // Both end up inside a shell command, so only plain path characters are allowed.
  if (!/^[\w./-]+$/.test(testDir) || testDir.startsWith("/") || testDir.split("/").includes("..")) {
    throw new Error("TARGET_TEST_DIR must be a plain relative path");
  }
  if (!/^[\w.-]+$/.test(testSuffix)) throw new Error("TARGET_TEST_SUFFIX has unsupported characters");

  return {
    rootDir: root,
    dbPath: join(root, "data", "proofshift.db"),
    workDir: join(root, "work"),
    evidenceDir: join(root, "evidence"),
    runsDir: join(root, "runs"),
    target: {
      repo,
      issueRepo: repoName("ISSUE_REPO", text("ISSUE_REPO", repo)),
      cloneUrl: text("TARGET_CLONE_URL", `https://github.com/${repo}.git`),
      baseBranch: text("TARGET_BASE_BRANCH", "main"),
      ref: text("TARGET_REF"),
      installCommand: text("TARGET_INSTALL_COMMAND", "npm ci --ignore-scripts"),
      testCommand,
      fullTestCommand: text("TARGET_FULL_TEST_COMMAND", "npx vitest run"),
      testDir,
      testSuffix
    },
    queue: {
      issues: parseIssues(text("ISSUES")),
      label: text("ISSUE_LABEL"),
      shiftHours: positive(env, "SHIFT_HOURS", 6.5),
      pollMinutes: positive(env, "POLL_MINUTES", 10)
    },
    tirion: {
      bin: text("TIRION_BIN", "tirion"),
      args: stringArray("TIRION_ARGS", text("TIRION_ARGS", "[]")),
      timeoutMs: positive(env, "TIRION_TIMEOUT_MINUTES", 20) * 60_000
    },
    sandbox: {
      mode,
      image: text("SANDBOX_IMAGE", "node:22-bookworm-slim"),
      timeoutMs: positive(env, "TEST_TIMEOUT_MINUTES", 10) * 60_000
    },
    sonar: {
      hostUrl: text("SONAR_HOST_URL", "https://sonarcloud.io").replace(/\/+$/, ""),
      organization: text("SONAR_ORGANIZATION"),
      projectKey: text("SONAR_PROJECT_KEY"),
      token: text("SONAR_TOKEN"),
      analysis,
      scannerScript: fileURLToPath(new URL("../../node_modules/@sonar/scan/bin/sonar-scanner.js", import.meta.url)),
      pollMs: 5_000
    },
    github: { apiUrl: "https://api.github.com", pushUrl: `https://github.com/${repo}.git`, token: text("GITHUB_TOKEN") },
    author: { name: text("GIT_AUTHOR_NAME"), email: text("GIT_AUTHOR_EMAIL") },
    maxRetries: 2,
    retryBackoffMs: 5_000
  };
}

export function loadConfigFromDisk(rootDir = process.cwd()): Config {
  const envFile = join(rootDir, ".env");
  if (existsSync(envFile)) process.loadEnvFile(envFile);
  return loadConfig(process.env, rootDir);
}
