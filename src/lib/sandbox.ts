import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import type { Config } from "./config.ts";
import { childEnv, exec, findProgram, type ExecResult } from "./exec.ts";

/**
 * Runs target-repo commands. Installing dependencies needs the network; everything else, including
 * every test run that counts as evidence, runs in a container with the network disabled.
 */
export class Sandbox {
  private readonly config: Config;

  constructor(config: Config) {
    this.config = config;
  }

  get description(): string {
    return this.config.sandbox.mode === "docker"
      ? `docker ${this.config.sandbox.image}, network disabled`
      : "local process, NOT isolated";
  }

  async install(dir: string): Promise<void> {
    const result = await this.run(dir, this.config.target.installCommand, true);
    if (result.timedOut || result.exitCode !== 0) {
      throw new Error(`Dependency install failed (${result.timedOut ? "timeout" : `exit ${result.exitCode}`}): ${result.output.slice(-1500)}`);
    }
  }

  runTest(dir: string, testPath: string): Promise<ExecResult> {
    return this.run(dir, this.config.target.testCommand.replaceAll("{test}", testPath), false);
  }

  runFullSuite(dir: string): Promise<ExecResult> {
    return this.run(dir, this.config.target.fullTestCommand, false);
  }

  private async run(dir: string, command: string, network: boolean): Promise<ExecResult> {
    const { mode, image, timeoutMs } = this.config.sandbox;
    // No colour codes, so failure messages can be compared as plain text.
    const plain = { CI: "1", NO_COLOR: "1", FORCE_COLOR: "0" };
    if (mode === "local") return exec(command, [], { cwd: dir, timeoutMs, env: childEnv(plain), shell: true });

    const name = `proofshift-${randomUUID()}`;
    const args = [
      "run", "--rm", "--name", name,
      "--network", network ? "bridge" : "none",
      "--cap-drop", "ALL", "--security-opt", "no-new-privileges",
      "--memory", "2g", "--pids-limit", "512",
      ...Object.entries(plain).flatMap(([key, value]) => ["-e", `${key}=${value}`]),
      "-e", "HOME=/tmp", "-e", "npm_config_cache=/tmp/.npm",
      // Without DAC_OVERRIDE, root in the container cannot write to a normal user's folder on Linux.
      ...(process.getuid && process.getgid ? ["--user", `${process.getuid()}:${process.getgid()}`] : []),
      // Hide .git: a hook or config planted by target code would otherwise run on the host.
      "-v", `${dir}:/app`, "--tmpfs", "/app/.git", "-w", "/app",
      image, "sh", "-c", command
    ];
    const result = await exec("docker", args, {
      cwd: dir,
      timeoutMs,
      // Killing the docker client does not stop the container.
      onTimeout: () => { spawn(findProgram("docker") ?? "docker", ["kill", name], { stdio: "ignore", windowsHide: true }).on("error", () => {}); }
    });
    // 125 is docker's own failure. It must never be mistaken for a failing test.
    if (result.exitCode === 125) throw new Error(`Docker could not start the sandbox: ${result.output.slice(-800)}`);
    return result;
  }
}
