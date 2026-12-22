# ProofShift

**No Proof. No Ticket.**

ProofShift is an evidence-first autonomous software engineering system designed to turn bug reports into reproducible evidence and carefully verified fix proposals. Human review remains mandatory before any change is merged.

> **Implementation status:** This repository currently contains a standalone HTML reporting prototype and mock data. The autonomous investigation and fix workflow described below is the project design, not an implemented capability in this checkout.

## Project overview

Maintainers often receive more bug reports than they have time to investigate. A report may be incomplete, difficult to reproduce, or describe expected behavior that needs human judgement. ProofShift aims to reduce that investigation burden by asking its agents to produce evidence that developers can inspect and rerun—not just an AI-generated opinion.

The target users are maintainers and small software teams managing GitHub issue backlogs.

## Problem statement

A coding assistant can suggest a plausible fix without establishing that a reported bug exists, that a proposed test captures it, or that the change preserves existing behavior. Maintainers still have to reproduce the issue, validate the fix, and decide whether it is safe to merge.

## Proposed solution

For each configured bug report, ProofShift is designed to generate a regression test, execute it repeatedly in an isolated environment, and classify the outcome from observed results. For a sufficiently reproduced bug, it may locate the breaking change and propose a fix. An independent verification stage should run the tests and require the real SonarQube quality gate to pass before preparing a pull request.

ProofShift does not merge changes automatically. A person reviews and approves any pull request.

## How ProofShift works

The planned end-to-end workflow is:

1. **Ingest and interpret** an issue from a configured GitHub repository.
2. **Generate a candidate reproduction test** with Tirion.
3. **Run the test in a network-disabled Docker environment** and save outputs.
4. **Evaluate evidence** across three runs, comparing the failures with the report and checking whether the stack points into project code.
5. **Assign a verdict:** Proven, Needs confirmation, Not reproduced, Duplicate, or Blocked.
6. **For a proven issue, propose a fix** on a separate branch without changing the protected reproduction test.
7. **Independently verify the change** with the test suite and SonarQube quality gate.
8. **Prepare a pull request only after verification passes**, then produce Proof Cards and a Morning Report.
9. **Checkpoint work** so an interrupted run can resume without repeating completed steps.

This workflow is planned. The current implementation does not yet execute these stages.

## Key features

### Present in this checkout

- A responsive HTML Proof Card template for verdict and evidence fields.
- A TypeScript command-line renderer that reads a JSON evidence export and generates a static Morning Report.
- Summary counts for all five verdict categories.
- Normalization for missing or malformed test-run entries; incomplete non-mock Proven records are downgraded to Blocked.
- HTML escaping for displayed values and restricted link schemes.
- A clearly labelled mock fixture covering all five verdicts.

### Planned for the complete system

- Configurable GitHub issue ingestion and duplicate handling.
- Omega-orchestrated agent workflow and persisted handoffs.
- Tirion-generated reproduction tests and fixes.
- Network-disabled test execution.
- Breaking-commit discovery and independent fix verification.
- SonarQube Cloud quality-gate enforcement.
- GitHub pull-request preparation.
- SQLite persistence, checkpoints, and crash recovery.

## System architecture

The project specification describes three Omega workers, with the original five responsibilities represented as distinct stages:

| Worker | Logical responsibilities |
|---|---|
| Investigator | Intake, Reproducer, and Skeptic |
| Engineer | Fixer |
| Verifier | Independent verification and Reporter output |

The intended data path is:

```text
GitHub issues
    -> Investigator: parse issue, generate test, collect reproduction evidence
    -> Engineer: propose a fix for a sufficiently proven issue
    -> Verifier: independently run tests and check the SonarQube gate
    -> pull-request proposal and static report
```

SQLite checkpoints and evidence are intended to support recovery and reporting. This architecture is a design description; no Omega workers, GitHub integration, SQLite implementation, or live evidence pipeline are present in this checkout.

## Technology stack

**Specified for the planned system:** TypeScript, Node.js 22.18 or later, Omega (`@future-agi/omega-core`, `@future-agi/omega-sdk`, and `@future-agi/omega-memory`), Tirion, SonarQube Cloud, Docker, Vitest, SQLite, and static HTML.

**Used by the current reporting prototype:** TypeScript executed with Node.js type stripping, Node.js built-in modules, JSON input, and HTML/CSS. No third-party project dependencies are declared.

## Installation and prerequisites

The repository does not currently include a `package.json`, lockfile, dependency installation script, or complete application entry point. Consequently, there is no project installation command yet.

The report generator was run in this workspace with Node.js 25.9.0. The project specification targets Node.js 22.18 or later; execution on the minimum specified version has not been verified here.

## Configuration and environment variables

No `.env.example`, runtime configuration module, or environment variables are currently defined. GitHub, SonarQube, and model credentials will be required only when their planned integrations are implemented. Do not add credentials to mock fixtures or commit secrets.

## How to run the project

Run commands from the repository root.

Generate the mock Morning Report:

```sh
node --experimental-strip-types scripts/generate-report.ts fixtures/mock-evidence.json runs/morning-report.html
```

Run the report-generator tests:

```sh
node --experimental-strip-types --test tests/generate-report.test.ts
```

The report command reads the supplied JSON export and the `templates/proof-card.html` template. The current fixture is synthetic preview data, not evidence from an actual repository or investigation.

## Example workflow

1. Use `fixtures/mock-evidence.json` as input.
2. Run the report-generation command above.
3. Open [`runs/morning-report.html`](runs/morning-report.html) in a browser.
4. Confirm the five mock verdict examples and the prominent **MOCK ONLY** notices.

The generator is currently a read-only JSON consumer. It does not read SQLite or create real issue evidence.

## Demo and screenshots

The generated [HTML report preview](runs/morning-report.html) is available in the repository and contains mock data only. No screenshots or recording of a live end-to-end workflow are currently available.

## Current implementation status and limitations

| Area | Status |
|---|---|
| Proof Card template | Implemented |
| JSON-to-HTML Morning Report renderer | Implemented |
| Five-verdict mock preview | Implemented; synthetic data only |
| Report rendering tests | Implemented |
| Real evidence export contract | Proposed; not confirmed by an application producer |
| GitHub ingestion, Omega workers, Tirion calls, and Docker sandbox | Not implemented |
| SQLite evidence storage and crash recovery | Not implemented |
| Fix generation, independent verification, SonarQube, and pull requests | Not implemented |
| Target repository reproduction | Pending; no target repository has been configured |
| License file | Not present; license must be confirmed and added before release |

The current report generator should not be treated as a security boundary or as proof that an issue is real. Its mock fixture includes synthetic run results and gate labels for display testing; these are not actual test executions, SonarQube results, commits, or pull requests. The production evidence schema and read-only interface still need confirmation.

## Future enhancements

Planned work includes the full issue-to-proof workflow, an agreed evidence export or read-only database interface, checkpointed recovery, configurable target repositories, and a real end-to-end demonstration. Optional algorithmic enhancements such as delta debugging, fault localization, advanced duplicate ranking, and mutation testing should follow only after the core workflow is stable.

## Contributing

Contributions should preserve the evidence-first principle: never present missing or incomplete verification as success, never label mock data as real, and never merge automatically. Keep credentials out of source control. The project is still under construction; runtime interfaces and contribution checks are not yet established.

## License

The implementation plan specifies MIT, but this checkout does not contain a `LICENSE` file. The applicable license is therefore not yet confirmed or included.
