# Person 2 to Person 1 Integration Contract

Status: **PROPOSED - NOT CONFIRMED**

This document defines the read-only data interface expected by Person 2. It is not
a database schema and does not change Person 1's implementation. Person 1 must
confirm names, locations and data types before Person 2 integrates real evidence.

## 1. Integration boundary

Person 1 owns:

- SQLite schema and database implementation.
- Omega worker orchestration.
- Worker results and checkpoints.
- Tirion test and fix generation.
- Docker test execution.
- SonarQube gate checks.
- Git and GitHub operations.
- Pull-request creation.

Person 2 owns:

- `templates/proof-card.html`.
- `scripts/generate-report.ts`.
- Static Proof Card and Morning Report output.
- Mock preview fixtures.
- Demo, README and submission documentation.

Person 2 must consume an evidence export or a read-only interface. It must not
read and infer evidence from worker implementation details or create a competing
SQLite schema.

## 2. Preferred integration form

The preferred handoff is a JSON evidence export generated or supplied by Person 1,
matching the proposed shape below.

Acceptable alternatives are:

1. A read-only SQLite query/API exposed by Person 1.
2. A JSON Lines or JSON file written to `evidence/` for each completed issue.
3. A stable exported TypeScript type and data adapter owned by Person 1.

Person 2 should not directly open or migrate Person 1's database until the
database path and access contract are confirmed.

## 3. Proposed run-level fields

| Field | Proposed type | Requirement | Meaning |
|---|---|---|---|
| `runId` | `string` | Mandatory | Unique run identifier |
| `runStatus` | enum | Mandatory | `running`, `completed`, `interrupted`, `blocked` |
| `startedAt` | ISO 8601 `string` | Mandatory | Run start time |
| `generatedAt` | ISO 8601 `string` | Mandatory | Report generation time |
| `completedAt` | ISO 8601 `string \| null` | Optional | Run completion time |
| `mock` | `boolean` | Mandatory | Must be `true` only for synthetic preview data |
| `cards` | `array` | Mandatory | One record per issue processed by the run |

The proposed values must be confirmed. These names are not evidence of an existing
Person 1 schema.

## 4. Proposed issue/card fields

| Field | Proposed type | Requirement | Meaning |
|---|---|---|---|
| `id` | `string` | Mandatory | ProofShift issue/job identifier |
| `title` | `string` | Mandatory | Issue title or safe fallback |
| `issueReference` | `string \| null` | Optional | Displayable issue reference |
| `repositoryUrl` | `string \| null` | Optional | Configured target repository URL |
| `issueUrl` | `string \| null` | Optional | Original issue URL |
| `issueNumber` | `integer \| null` | Optional | Issue number |
| `verdict` | enum | Mandatory | `PROVEN`, `NEEDS_CONFIRMATION`, `NOT_REPRODUCED`, `DUPLICATE`, `BLOCKED` |
| `summary` | `string \| null` | Mandatory | Human-readable result summary |
| `runs` | fixed array of 3 | Mandatory for reported cards | Three test execution records |
| `errorType` | `string \| null` | Conditional | Reported or reproduced error type |
| `errorMessage` | `string \| null` | Conditional | Reported or reproduced error message |
| `stackInsideProjectCode` | `boolean \| null` | Conditional | Whether the matching stack remains inside project code |
| `testPath` | `string \| null` | Conditional | Reproduction test path |
| `testHash` | `string \| null` | Conditional | Hash of the protected test file |
| `testHashVerified` | `boolean \| null` | Optional | Whether the hash matches the stored file |
| `breakingCommit` | `string \| null` | Optional | Verified breaking commit |
| `suspectLocation` | `string \| null` | Optional | Fault location if known |
| `sonarGate` | enum | Conditional | `PASSED`, `FAILED`, `PENDING`, `BLOCKED`, or `null` |
| `sonarLink` | `string \| null` | Optional | Sonar report or analysis link |
| `pullRequestUrl` | `string \| null` | Optional | Created PR URL |
| `pullRequestState` | enum or `null` | Optional | Proposed: `OPEN`, `EXISTS`, `NOT_CREATED`, `BLOCKED` |
| `duplicateOf` | `string \| null` | Conditional | Original issue or report reference |
| `blockedReason` | `string \| null` | Conditional | Honest setup, model or tool failure |
| `workerSteps` | `array \| null` | Optional | Completed stage names and timestamps |
| `checkpointStatus` | enum or `null` | Optional | `completed`, `interrupted`, `resumed` |
| `mock` | `boolean` | Mandatory | Synthetic preview marker; must be `false` for real evidence |

## 5. Proposed test-run fields

Each of the three `runs` entries must contain:

| Field | Proposed type | Requirement | Meaning |
|---|---|---|---|
| `status` | enum | Mandatory | `pass`, `fail`, `error`, `not_run` |
| `exitCode` | `integer \| null` | Mandatory | Process exit code when available |
| `output` | `string \| null` | Optional | Sanitized and bounded test output |
| `startedAt` | ISO 8601 `string \| null` | Optional | Run start time |
| `completedAt` | ISO 8601 `string \| null` | Optional | Run completion time |
| `errorType` | `string \| null` | Optional | Run-specific error type |
| `errorMessage` | `string \| null` | Optional | Run-specific error message |

Missing run data must render as `Unavailable` or `NOT RUN`. It must not be
interpreted as a pass or a proven result.

## 6. Proposed verdict behavior

### `PROVEN`

Display only when Person 1 supplies evidence that all required verification
conditions were satisfied.

The report must not infer Proven solely from three `fail` statuses. Person 1 must
also confirm that the same reported error signature matched and that the stack
remained inside project code.

### `NEEDS_CONFIRMATION`

Display when the test failed but correctness requires maintainer judgement.
Include the test evidence and any explanation from Person 1.

### `NOT_REPRODUCED`

Display when no qualifying failing test was found. Include a bounded description
of what was attempted and never describe the report as fake.

### `DUPLICATE`

Display the original issue reference or URL when supplied. Without it, display
`Duplicate reference unavailable`.

### `BLOCKED`

Display the supplied setup, model or tool failure. Missing evidence must not be
coerced into a passing or successful state.

## 7. Data consumption

Person 2 can consume the contract in two phases.

### Phase A: Static JSON export

Person 1 provides a JSON file whose top level contains the run fields and cards.
Person 2 runs:

```text
node --experimental-strip-types scripts/generate-report.ts <evidence.json> <output.html>
```

This is currently implemented for a mock JSON shape. It is not yet confirmed as
the real Person 1 export format.

### Phase B: Direct evidence source

After confirmation, Person 2 may add a read-only adapter that:

1. Opens or receives evidence through Person 1's approved interface.
2. Normalizes it to `EvidenceExport`.
3. Validates mandatory fields.
4. Rejects or renders unknown verdicts honestly.
5. Generates Proof Cards and the Morning Report.

Person 2 must not write to SQLite or evidence files while producing reports.

## 8. Rendering requirements

- Missing fields use `Unavailable`.
- A real record must not show the mock banner.
- Mock records must show `MOCK ONLY - NOT REAL BUG EVIDENCE`.
- A real Proven card must show evidence fields, not a mock commit or link.
- HTML must be escaped.
- URLs must use only `http://` or `https://`.
- Long output must be bounded before rendering.
- A malformed runs array must fail safely and never be rendered as three failures.
- Unknown verdict values must not silently become Proven.
- Totals must count only recognized verdict values.

## 9. Confirmations required from Person 1

Person 1 must confirm:

1. SQLite database path and whether direct reads are approved.
2. Actual table names and column names, or the export file schema.
3. Exact issue, verdict and run state enums.
4. Whether evidence is one row per issue or a list of snapshots.
5. Where evidence files are written and their stable paths.
6. Test-run result format and bounded output storage.
7. How Person 1 represents a matching error signature.
8. How Person 1 distinguishes project-code stack matches from external frames.
9. Test hash storage and verification fields.
10. Breaking-commit and suspect-location fields.
11. Sonar gate result and Sonar analysis link format.
12. Pull-request URL and whether `EXISTS` is checked before creation.
13. Checkpoint stage names and recovery status.
14. Run timestamps and timezone format.
15. Whether the evidence export is transactionally complete or may contain
    interrupted records.
16. Where Person 2 should generate final HTML output.
17. Whether the export should include secrets or raw test output. It should not.

## 10. Remaining Person 2 work

After confirmation, Person 2 should:

- Replace or adapt the proposed JSON import with the confirmed interface.
- Add validation for malformed and missing evidence.
- Add tests for all five verdicts.
- Add tests for missing evidence and unknown verdicts.
- Keep mock fixtures isolated and unmistakably labelled.
- Generate the real Morning Report from agreed evidence.
- Complete target reproduction documentation after repository details arrive.
- Complete the demo and submission documents using verified results.

No additional feature implementation should begin until Person 1 confirms this
interface.
