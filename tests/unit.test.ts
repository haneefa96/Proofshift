import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { errorTypesIn, failureSignature, judgeReproduction, protectedChanges } from "../src/lib/analysis.ts";
import { loadConfig, parseIssues } from "../src/lib/config.ts";
import { childEnv, exec, redact, type ExecResult } from "../src/lib/exec.ts";

const run = (exitCode: number, output: string, timedOut = false): ExecResult => ({ exitCode, output, timedOut, durationMs: 1 });
const failure = run(1, "TypeError: Cannot read properties of undefined (reading 'x')\n    at a.js:1:1");

describe("judgeReproduction", () => {
  test("accepts identical failures of the reported type", () => {
    expect(judgeReproduction([failure, failure, failure], ["TypeError"]).reproduced).toBe(true);
  });
  test.each([
    ["no runs", [], "never run"],
    ["passing runs", [run(0, ""), run(0, "")], "passes on the reported code"],
    ["flaky runs", [failure, run(0, "")], "flaky"],
    ["timeouts", [run(1, "", true)], "timed out"],
    ["a missing import", [run(1, "Error: Cannot find module './x'")], "broken"],
    ["a different error type", [run(1, "RangeError: nope")], "names TypeError"],
    ["different errors", [failure, run(1, "TypeError: other")], "different errors"],
    ["a failure without an error", [run(1, "exit")], "without reporting an error"]
  ])("rejects %s", (_name, runs, reason) => {
    const result = judgeReproduction(runs, ["TypeError"]);
    expect(result.reproduced).toBe(false);
    expect(result.reason).toContain(reason);
  });
  test("a reported SyntaxError is a bug, not a broken test", () => {
    const syntax = run(1, "SyntaxError: Unexpected token");
    expect(judgeReproduction([syntax], ["SyntaxError"]).reproduced).toBe(true);
    expect(judgeReproduction([syntax], []).reproduced).toBe(false);
  });
});

test("failure signatures ignore colours and timings", () => {
  expect(failureSignature("\u001b[31mTypeError: slow after 12ms\u001b[39m")).toBe(failureSignature("TypeError: slow after 98 ms"));
});

test("error types are read from a report", () => {
  expect(errorTypesIn("TypeError here, then TypeError and MyCustomError. No Error.")).toEqual(["TypeError", "MyCustomError"]);
});

test("protected files are recognised", () => {
  const files = ["src/a.ts", "src/latest/b.ts", "test/a.test.ts", "src/a.spec.js", "package.json", "vitest.config.ts", ".github/workflows/ci.yml", "tsconfig.json"];
  expect(protectedChanges(files)).toEqual(files.slice(2));
});

describe("config", () => {
  test("rejects values that could reach a shell", () => {
    expect(() => loadConfig({ TARGET_REPO: "a/b", TARGET_TEST_DIR: "test; rm -rf" })).toThrow("TARGET_TEST_DIR");
    expect(() => loadConfig({ TARGET_REPO: "a/b", TARGET_TEST_DIR: "../up" })).toThrow("TARGET_TEST_DIR");
    expect(() => loadConfig({ TARGET_REPO: "nope" })).toThrow("TARGET_REPO");
  });
  test("isolates tests by default", () => {
    expect(loadConfig({ TARGET_REPO: "a/b" }).sandbox.mode).toBe("docker");
  });
  test("parses issue lists", () => {
    expect(parseIssues("#209, 7,7")).toEqual([209, 7]);
    expect(() => parseIssues("12x")).toThrow("not an issue number");
  });
});

describe("exec", () => {
  test("keeps our tokens away from child processes and out of text", () => {
    process.env.GITHUB_TOKEN = "secret-value-123";
    try {
      expect(childEnv().GITHUB_TOKEN).toBeUndefined();
      expect(redact("token secret-value-123 leaked")).toBe("token [redacted] leaked");
    } finally {
      delete process.env.GITHUB_TOKEN;
    }
    expect(redact(`ghp_${"a".repeat(36)}`)).toBe("[redacted]");
  });

  test("a timeout ends the process", async () => {
    const result = await exec(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { cwd: tmpdir(), timeoutMs: 500 });
    expect(result.timedOut).toBe(true);
    expect(result.durationMs).toBeLessThan(20_000);
  });

  test.runIf(process.platform === "win32")("starts .cmd programs, and refuses arguments cmd.exe would interpret", async () => {
    const dir = mkdtempSync(join(tmpdir(), "proofshift cmd-"));
    try {
      const program = join(dir, "tool.cmd");
      writeFileSync(program, "@echo got %2\r\n");
      const result = await exec(program, ["--prompt", "Read the task."], { cwd: dir, timeoutMs: 10_000 });
      expect(result.output).toContain('got "Read the task."');
      await expect(exec(program, ["a & calc"], { cwd: dir, timeoutMs: 10_000 })).rejects.toThrow("Unsafe argument");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
