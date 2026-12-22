import type { ExecResult } from "./exec.ts";

/** Failures of the test itself or its setup. They say nothing about the bug. */
const BROKEN_TEST = /Cannot find (?:module|package)|ERR_MODULE_NOT_FOUND|\bSyntaxError\b|Failed to (?:load|resolve)|No test (?:files?|suite) found|Transform failed|command not found|is not recognized as/i;
const ERROR_LINE = /^[^\w]*(?:Caused by: |Uncaught )?(?:[A-Z]\w*)?(?:Error|Exception)\b/;

/** Error types a bug report mentions, such as TypeError. */
export function errorTypesIn(text: string): string[] {
  return [...new Set(text.match(/\b[A-Z]\w*(?:Error|Exception)\b/g) ?? [])];
}

/** The error lines of a run without the parts that change between identical runs. */
export function failureSignature(output: string): string {
  const lines = output
    .replace(/\u001b\[[0-9;]*m/g, "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => ERROR_LINE.test(line))
    .map((line) => line.replace(/0x[0-9a-f]+/gi, "<addr>").replace(/\b\d+(?:\.\d+)?\s?ms\b/g, "<time>"));
  return [...new Set(lines)].sort().join("\n").slice(0, 2000);
}

export interface Reproduction {
  reproduced: boolean;
  reason: string;
  signature: string;
}

/**
 * Decides from process results alone whether the bug was shown. Every run must fail, with the same
 * error, and with an error type the report names if it names any.
 */
export function judgeReproduction(runs: ExecResult[], expectedErrors: string[]): Reproduction {
  const signatures = runs.map((run) => failureSignature(run.output));
  const signature = signatures[0] ?? "";
  const no = (reason: string): Reproduction => ({ reproduced: false, reason, signature });

  if (runs.length === 0) return no("The test was never run.");
  if (runs.some((run) => run.timedOut)) return no("The test timed out.");
  const passes = runs.filter((run) => run.exitCode === 0).length;
  if (passes === runs.length) return no("The test passes on the reported code, so it does not show a bug.");
  if (passes > 0) return no(`The result is flaky: ${passes} of ${runs.length} runs passed.`);
  const broken = runs.map((run) => BROKEN_TEST.exec(run.output)?.[0]).find(Boolean);
  if (broken && !expectedErrors.some((type) => broken.includes(type))) return no(`The test is broken and never reached the bug: ${broken}.`);
  if (!signature) return no("The test command failed without reporting an error.");
  if (signatures.some((item) => item !== signature)) return no("The runs failed with different errors.");
  if (expectedErrors.length > 0 && !expectedErrors.some((type) => signature.includes(type))) {
    return no(`The report names ${expectedErrors.join(" or ")}, but the test failed with: ${signature.split("\n")[0]}`);
  }
  return { reproduced: true, reason: `Failed ${runs.length} of ${runs.length} runs with the same error.`, signature };
}

const PROTECTED = [
  /(^|\/)(__tests__|tests?|specs?|__mocks__|__snapshots__)\//i,
  /\.(test|spec)\.[cm]?[jt]sx?$/i,
  /(^|\/)(package(-lock)?\.json|npm-shrinkwrap\.json|pnpm-(lock|workspace)\.yaml|yarn\.lock|\.npmrc)$/i,
  /(^|\/)(vite|vitest|jest|babel|eslint)[\w.-]*\.config\.[\w]+$/i,
  /(^|\/)(tsconfig[\w.-]*\.json|sonar-project\.properties|\.eslintrc[\w.]*)$/i,
  /^\.(github|git|husky|circleci)(\/|$)/i,
  /^\.(gitignore|gitattributes|gitmodules)$/i
];

/** Files a fix may not touch: changing them could make the checks pass without fixing the bug. */
export function protectedChanges(files: string[]): string[] {
  return files.filter((file) => PROTECTED.some((pattern) => pattern.test(file)));
}
