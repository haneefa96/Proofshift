import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { redact } from "./exec.ts";

export type JobStatus = "queued" | "running" | "done" | "failed";

/**
 * verified       both tests and the quality gate passed; a draft PR is waiting for a human
 * not_reproduced the bug could not be shown with running code
 * fix_failed     reproduced, but no candidate fix passed the tests
 * gate_failed    fixed, but the SonarQube quality gate did not pass
 * incomplete     something stopped the checks; nothing is claimed
 */
export type Outcome = "verified" | "not_reproduced" | "fix_failed" | "gate_failed" | "incomplete";

export interface Job {
  id: string;
  issueRepo: string;
  issueNumber: number;
  baseRef: string;
  status: JobStatus;
}

export interface Verdict {
  outcome: Outcome;
  summary: string;
  prUrl: string | null;
}

export interface EvidenceInput {
  jobId: string;
  stage: string;
  kind: string;
  /** Unique within the job. Writing the same key again replaces the row instead of adding one. */
  key: string;
  data: Record<string, unknown>;
  file?: { name: string; content: string };
}

export interface EvidenceRow {
  stage: string;
  kind: string;
  key: string;
  data: Record<string, unknown>;
  filePath: string | null;
  sha256: string | null;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS jobs (
  id           TEXT PRIMARY KEY,
  issue_repo   TEXT NOT NULL,
  issue_number INTEGER NOT NULL,
  base_ref     TEXT NOT NULL,
  title        TEXT,
  issue_url    TEXT,
  status       TEXT NOT NULL CHECK (status IN ('queued','running','done','failed')),
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL,
  UNIQUE (issue_repo, issue_number, base_ref)
) STRICT;
CREATE TABLE IF NOT EXISTS checkpoints (
  job_id     TEXT NOT NULL REFERENCES jobs(id),
  key        TEXT NOT NULL,
  payload    TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (job_id, key)
) STRICT;
CREATE TABLE IF NOT EXISTS evidence (
  id         INTEGER PRIMARY KEY,
  job_id     TEXT NOT NULL REFERENCES jobs(id),
  stage      TEXT NOT NULL,
  kind       TEXT NOT NULL,
  key        TEXT NOT NULL,
  data       TEXT NOT NULL,
  file_path  TEXT,
  sha256     TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (job_id, key)
) STRICT;
CREATE TABLE IF NOT EXISTS verdicts (
  job_id     TEXT PRIMARY KEY REFERENCES jobs(id),
  outcome    TEXT NOT NULL CHECK (outcome IN ('verified','not_reproduced','fix_failed','gate_failed','incomplete')),
  summary    TEXT NOT NULL,
  pr_url     TEXT,
  created_at TEXT NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS runs (
  id           TEXT PRIMARY KEY,
  pid          INTEGER NOT NULL,
  status       TEXT NOT NULL CHECK (status IN ('running','finished','stopped','interrupted')),
  resumed_from TEXT,
  log_path     TEXT NOT NULL,
  started_at   TEXT NOT NULL,
  heartbeat_at TEXT NOT NULL,
  ended_at     TEXT
) STRICT;
`;

const now = (): string => new Date().toISOString();
export const sha256 = (content: string | Buffer): string => createHash("sha256").update(content).digest("hex");

function toJob(row: Record<string, unknown>): Job {
  return {
    id: String(row.id),
    issueRepo: String(row.issue_repo),
    issueNumber: Number(row.issue_number),
    baseRef: String(row.base_ref),
    status: row.status as JobStatus
  };
}

export class Store {
  readonly db: DatabaseSync;
  private readonly rootDir: string;
  private readonly evidenceDir: string;

  constructor(options: { dbPath: string; rootDir: string; evidenceDir: string }) {
    mkdirSync(dirname(options.dbPath), { recursive: true });
    this.rootDir = options.rootDir;
    this.evidenceDir = options.evidenceDir;
    this.db = new DatabaseSync(options.dbPath, { timeout: 5_000 });
    // WAL lets the report generator read during a run. FULL means a checkpoint survives power loss.
    this.db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA foreign_keys = ON;");
    this.db.exec(SCHEMA);
  }

  close(): void {
    this.db.close();
  }

  /** Adding the same issue at the same base twice returns the existing job. */
  enqueue(issueRepo: string, issueNumber: number, baseRef: string): { job: Job; created: boolean } {
    const id = `issue-${issueNumber}-${sha256(`${issueRepo}#${issueNumber}@${baseRef}`).slice(0, 8)}`;
    const result = this.db
      .prepare("INSERT INTO jobs (id, issue_repo, issue_number, base_ref, status, created_at, updated_at) VALUES (?, ?, ?, ?, 'queued', ?, ?) ON CONFLICT DO NOTHING")
      .run(id, issueRepo, issueNumber, baseRef, now(), now());
    return { job: this.job(id), created: result.changes > 0 };
  }

  job(id: string): Job {
    const row = this.db.prepare("SELECT * FROM jobs WHERE id = ?").get(id);
    if (!row) throw new Error(`Unknown job ${id}`);
    return toJob(row);
  }

  /** Interrupted jobs first, then queued ones, oldest first. */
  pendingJobs(): Job[] {
    return this.db
      .prepare("SELECT * FROM jobs WHERE status IN ('running','queued') ORDER BY status = 'queued', created_at, id")
      .all().map(toJob);
  }

  jobsForIssue(issueNumber: number): Job[] {
    return this.db.prepare("SELECT * FROM jobs WHERE issue_number = ? ORDER BY created_at").all(issueNumber).map(toJob);
  }

  setJobStatus(id: string, status: JobStatus): void {
    this.db.prepare("UPDATE jobs SET status = ?, updated_at = ? WHERE id = ?").run(status, now(), id);
  }

  setJobIssue(id: string, title: string, url: string): void {
    this.db.prepare("UPDATE jobs SET title = ?, issue_url = ?, updated_at = ? WHERE id = ?").run(title, url, now(), id);
  }

  saveCheckpoint(jobId: string, key: string, payload: unknown): void {
    this.db
      .prepare("INSERT INTO checkpoints (job_id, key, payload, created_at) VALUES (?, ?, ?, ?) ON CONFLICT (job_id, key) DO UPDATE SET payload = excluded.payload, created_at = excluded.created_at")
      .run(jobId, key, JSON.stringify(payload), now());
  }

  loadCheckpoint<T>(jobId: string, key: string): T | undefined {
    const row = this.db.prepare("SELECT payload FROM checkpoints WHERE job_id = ? AND key = ?").get(jobId, key);
    return row ? (JSON.parse(String(row.payload)) as T) : undefined;
  }

  saveEvidence(input: EvidenceInput): void {
    let filePath: string | null = null;
    let hash: string | null = null;
    if (input.file) {
      const content = redact(input.file.content);
      const absolute = join(this.evidenceDir, input.jobId, input.file.name);
      mkdirSync(dirname(absolute), { recursive: true });
      writeFileSync(absolute, content);
      filePath = relative(this.rootDir, absolute).replaceAll("\\", "/");
      hash = sha256(content);
    }
    this.db
      .prepare(`INSERT INTO evidence (job_id, stage, kind, key, data, file_path, sha256, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (job_id, key) DO UPDATE SET stage = excluded.stage, kind = excluded.kind, data = excluded.data,
        file_path = excluded.file_path, sha256 = excluded.sha256, created_at = excluded.created_at`)
      .run(input.jobId, input.stage, input.kind, input.key, redact(JSON.stringify(input.data)), filePath, hash, now());
  }

  evidence(jobId: string, kind?: string): EvidenceRow[] {
    const rows = this.db.prepare("SELECT * FROM evidence WHERE job_id = ? AND (? IS NULL OR kind = ?) ORDER BY id").all(jobId, kind ?? null, kind ?? null);
    return rows.map((row) => ({
      stage: String(row.stage),
      kind: String(row.kind),
      key: String(row.key),
      data: JSON.parse(String(row.data)) as Record<string, unknown>,
      filePath: row.file_path === null ? null : String(row.file_path),
      sha256: row.sha256 === null ? null : String(row.sha256)
    }));
  }

  setVerdict(jobId: string, outcome: Outcome, summary: string, prUrl: string | null = null): void {
    if (outcome === "verified" && !prUrl) throw new Error("A verified verdict needs a PR");
    this.db
      .prepare("INSERT INTO verdicts (job_id, outcome, summary, pr_url, created_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT (job_id) DO UPDATE SET outcome = excluded.outcome, summary = excluded.summary, pr_url = excluded.pr_url, created_at = excluded.created_at")
      .run(jobId, outcome, redact(summary), prUrl, now());
  }

  verdict(jobId: string): Verdict | undefined {
    const row = this.db.prepare("SELECT * FROM verdicts WHERE job_id = ?").get(jobId);
    return row
      ? { outcome: row.outcome as Outcome, summary: String(row.summary), prUrl: row.pr_url === null ? null : String(row.pr_url) }
      : undefined;
  }

  clearVerdict(jobId: string): void {
    this.db.prepare("DELETE FROM verdicts WHERE job_id = ?").run(jobId);
  }

  activeRun(): { id: string; pid: number } | undefined {
    const row = this.db.prepare("SELECT id, pid FROM runs WHERE status = 'running' ORDER BY started_at DESC LIMIT 1").get();
    return row ? { id: String(row.id), pid: Number(row.pid) } : undefined;
  }

  startRun(id: string, logPath: string, resumedFrom: string | null): void {
    this.db
      .prepare("INSERT INTO runs (id, pid, status, resumed_from, log_path, started_at, heartbeat_at) VALUES (?, ?, 'running', ?, ?, ?, ?)")
      .run(id, process.pid, resumedFrom, logPath, now(), now());
  }

  heartbeat(id: string): void {
    this.db.prepare("UPDATE runs SET heartbeat_at = ? WHERE id = ?").run(now(), id);
  }

  endRun(id: string, status: "finished" | "stopped" | "interrupted"): void {
    this.db.prepare("UPDATE runs SET status = ?, ended_at = ? WHERE id = ?").run(status, now(), id);
  }
}
