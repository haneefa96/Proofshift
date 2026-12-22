# Architecture

ProofShift takes a GitHub bug report to one of five verdicts. A draft pull request exists only for
the verdict `verified`, and only a human can merge it.

```text
GitHub issue
    |
    v
night shift (src/shift.ts) ---- queue, heartbeat, restart after a crash
    |
    v
Omega workflow (src/workflow.ts), one checkpoint after every stage
    |
    +-- Investigator   prepare         clone at the reported commit, install, run the existing tests
    |                  reproduce       Tirion writes a failing test, which runs 3 times
    |
    +-- Engineer       fix             Tirion writes the smallest fix on a new branch
    |
    +-- Verifier       verify_tests    new clone, new install, failing test + full suite
                       verify_quality  SonarQube quality gate for the same commit
                       open_pr         push the branch, open a draft PR
    |
    v
SQLite (data/proofshift.db) + evidence/ ---- read by the Proof Card and Morning Report
```

## Verdicts

| Outcome | Meaning |
| --- | --- |
| `verified` | Reproduced, fixed, and passed both the tests and the quality gate. A draft PR is waiting. |
| `not_reproduced` | No test showed the bug on the reported code. |
| `fix_failed` | Reproduced, but no fix passed the tests. |
| `gate_failed` | The tests pass, but the quality gate does not. |
| `incomplete` | Something stopped the checks, such as an outage. Nothing is claimed. Can be retried. |

## What counts as evidence

Decisions come from exit codes, test output and the SonarQube API, never from what a model says.
`src/lib/analysis.ts` holds the rules. A bug counts as reproduced only if all three runs fail with the
same error, the test itself is not broken, and the error is of a type the report names, if it names any.

This shows that the code fails the way the report says. It cannot show that the generated test asserts
the right behaviour, which is one reason a human reviews every PR.

## Components

| File | Role |
| --- | --- |
| `scripts/start-night-shift.ts` | Checks the setup, then starts the unattended run |
| `src/index.ts` | Command line: `doctor`, `run`, `retry`, `status`, `baseline-scan` |
| `src/workflow.ts` | The Omega workflow and the path from a job to its verdict |
| `src/workers/` | The three workers, see [AGENTS.md](AGENTS.md) |
| `src/lib/tirion.ts` | Hands a task to the Tirion CLI |
| `src/lib/sonar.ts` | Runs the scanner and reads the gate of that exact analysis |
| `src/lib/github.ts` | Reads issues, pushes a branch, opens a draft PR. Has no merge call |
| `src/lib/sandbox.ts` | Runs target code in Docker |
| `src/lib/checkpoint.ts` | Saves and resumes, see [CHECKPOINTS.md](CHECKPOINTS.md) |
| `src/lib/db.ts` | The SQLite schema |

## Safety

- Tests run in a container with no network, no extra privileges, and limited memory and processes. Only
  the dependency install has network access, and the default command skips install scripts.
- The container cannot see `.git`, so target code cannot plant a hook that runs on the host.
- Issue text is written by strangers. It reaches Tirion in a file, marked as a description and not as
  instructions, and never becomes part of a command line.
- GitHub and SonarQube tokens are removed from the environment of Tirion and of every test.
- A fix that touches tests, manifests, lock files or tool configuration is rejected.
- **Limit:** Tirion runs on the host, not in the container. Use an account without access to
  anything sensitive.
- **Limit:** `SANDBOX=local` turns isolation off. The evidence then says so.

## Data contract for the reports

Open `data/proofshift.db` read-only. File paths are relative to the project folder.

| Table | Columns |
| --- | --- |
| `jobs` | `id`, `issue_repo`, `issue_number`, `base_ref`, `title`, `issue_url`, `status`, `created_at`, `updated_at` |
| `verdicts` | `job_id`, `outcome`, `summary`, `pr_url`, `created_at` |
| `evidence` | `id`, `job_id`, `stage`, `kind`, `key`, `data` (JSON), `file_path`, `sha256`, `created_at` |
| `runs` | `id`, `pid`, `status`, `resumed_from`, `log_path`, `started_at`, `heartbeat_at`, `ended_at` |
| `checkpoints` | `job_id`, `key`, `payload`, `created_at` (internal) |

| Evidence `kind` | Useful fields in `data` | File |
| --- | --- | --- |
| `issue` | `number`, `title`, `url`, `repo` | The report |
| `baseline` | `passed`, `exitCode`, `commit`, `sandbox` | Output |
| `reproduction_run` | `attempt`, `run`, `passed`, `exitCode`, `commit`, `sandbox` | Output |
| `failing_test` | `path`, `signature`, `attempt`, `commit`, `runs` | The test |
| `tirion_session` | `attempt`, `durationMs`, `files` or `discardedFiles` | Task and output |
| `patch` | `attempt`, `files`, `forbidden` | The diff |
| `fix_run`, `verification_run` | `scope` (`failing_test` or `full_suite`), `passed`, `exitCode`, `commit` | Output |
| `quality_gate` | `passed`, `status`, `conditions`, `dashboardUrl`, `commit` | None |
| `pull_request` | `url`, `branch`, `commit`, `draft` | None |

Titles, reports and test output come from outside. Escape them before putting them in HTML.
