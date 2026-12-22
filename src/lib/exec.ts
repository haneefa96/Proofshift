import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { delimiter, extname, isAbsolute, join } from "node:path";

export interface ExecResult {
  exitCode: number | null;
  output: string;
  timedOut: boolean;
  durationMs: number;
}

export interface ExecOptions {
  cwd: string;
  timeoutMs: number;
  env?: Record<string, string | undefined>;
  /** Run `command` as a shell command line. Only for commands from our own config. */
  shell?: boolean;
  onTimeout?: () => void;
}

/** Enough to hold a test report; the end of the output is what matters, so the start is dropped. */
const MAX_OUTPUT = 400_000;

const SECRET_KEYS = ["GITHUB_TOKEN", "GH_TOKEN", "SONAR_TOKEN"];

/** The parent environment without ProofShift's own credentials. */
export function childEnv(extra: Record<string, string | undefined> = {}): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const key of SECRET_KEYS) delete env[key];
  return { ...env, ...extra };
}

/** Removes known credentials before text is logged, stored or sent anywhere. */
export function redact(text: string): string {
  let clean = text;
  for (const key of SECRET_KEYS) {
    const secret = process.env[key];
    if (secret && secret.length >= 8) clean = clean.replaceAll(secret, "[redacted]");
  }
  return clean.replace(/\b(gh[pousr]_|github_pat_|sq[apu]_)\w{16,}/g, "[redacted]");
}

/** Finds a program on PATH, including Windows .exe/.cmd/.bat names. */
export function findProgram(name: string): string | undefined {
  const extensions = process.platform === "win32" && !extname(name) ? [".exe", ".cmd", ".bat"] : [""];
  const folders = isAbsolute(name) ? [""] : (process.env.PATH ?? process.env.Path ?? "").split(delimiter);
  if (process.platform === "win32" && name === "git") folders.push("C:\\Program Files\\Git\\cmd");
  for (const folder of folders) {
    for (const extension of extensions) {
      const candidate = folder ? join(folder, name + extension) : name + extension;
      if (existsSync(candidate)) return candidate;
    }
  }
  return undefined;
}

function killTree(pid: number): void {
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore" });
    return;
  }
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    // The process ended on its own.
  }
}

export function exec(command: string, args: string[], options: ExecOptions): Promise<ExecResult> {
  const started = Date.now();
  let file = command;
  let argv = args;
  let shell = options.shell ?? false;
  if (!shell) {
    file = findProgram(command) ?? command;
    if (/\.(cmd|bat)$/i.test(file)) {
      // Node cannot start batch files directly. Refuse anything cmd.exe would interpret.
      const unsafe = args.find((arg) => /["%!^&|<>\r\n]/.test(arg));
      if (unsafe !== undefined) return Promise.reject(new Error(`Unsafe argument for ${command}: ${unsafe}`));
      file = `"${file}"`;
      argv = args.map((arg) => `"${arg}"`);
      shell = true;
    }
  }

  return new Promise((resolvePromise, reject) => {
    const child = spawn(file, argv, {
      cwd: options.cwd,
      env: options.env ?? childEnv(),
      shell,
      windowsHide: true,
      detached: process.platform !== "win32",
      stdio: ["ignore", "pipe", "pipe"]
    });
    let output = "";
    let timedOut = false;
    const collect = (chunk: string): void => {
      output += chunk;
      if (output.length > MAX_OUTPUT * 2) output = output.slice(-MAX_OUTPUT);
    };
    child.stdout.setEncoding("utf8").on("data", collect);
    child.stderr.setEncoding("utf8").on("data", collect);
    const timer = setTimeout(() => {
      timedOut = true;
      options.onTimeout?.();
      if (child.pid) killTree(child.pid);
    }, options.timeoutMs);
    child.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once("close", (exitCode) => {
      clearTimeout(timer);
      resolvePromise({ exitCode, output: redact(output.slice(-MAX_OUTPUT)), timedOut, durationMs: Date.now() - started });
    });
  });
}

/** Like exec, but anything other than a clean exit throws. */
export async function execOk(command: string, args: string[], options: ExecOptions): Promise<string> {
  const result = await exec(command, args, options);
  if (result.timedOut) throw new Error(`${command} timed out after ${options.timeoutMs} ms`);
  if (result.exitCode !== 0) {
    throw new Error(`${command} ${args[0] ?? ""} exited with ${result.exitCode}: ${result.output.trim().slice(-1500)}`);
  }
  return result.output;
}
