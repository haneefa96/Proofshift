# Workers

Three workers run in a fixed order. Each one hands over saved results, not a conversation, and each
stage runs as one step of the Omega workflow.

## Investigator (`src/workers/investigator.ts`)

Proves the bug, or says that it could not.

1. **prepare**: reads the issue, clones the target at the reported commit, installs dependencies and
   records whether the existing tests pass before any change.
2. **reproduce**: asks Tirion for one failing test, throws away any other file Tirion changed, and runs
   the test three times on the unchanged code. A rejected test goes back to Tirion with the reason.

Hands over: the failing test, its hash and the error. Without one, the verdict is `not_reproduced`.

## Engineer (`src/workers/engineer.ts`)

**fix**: creates the branch `proofshift/<job>`, commits the failing test, and asks Tirion for the smallest
change that makes it pass. A candidate is accepted only if:

- it changes no test, manifest, lock file or tool configuration;
- the failing test passes;
- the full test suite passes.

A rejected candidate is dropped, and the next attempt starts clean with the reason. Hands over: the fix
commit. Without one, the verdict is `fix_failed`.

## Verifier (`src/workers/verifier.ts`)

Trusts nothing from the Engineer's folder.

1. **verify_tests**: makes a new clone at the fix commit with a new install, checks that the test is
   byte for byte the one that proved the bug, then runs it and the full suite.
2. **verify_quality**: runs the SonarQube analysis on that commit and reads the gate from the API. Only
   `OK` passes.
3. **open_pr**: checks again that both results are for this exact commit, pushes the branch and opens a
   draft PR.

## Limits for all workers

- Tirion gets at most three attempts for the test and three for the fix (one try and two retries).
- A stage that hits an error, such as a network failure, is also tried up to three times by Omega.
  After that the verdict is `incomplete`.
- Tirion, tests and the SonarQube analysis all have time limits.
- No worker can approve or merge a pull request.
