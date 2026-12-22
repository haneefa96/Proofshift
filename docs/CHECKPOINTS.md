# Checkpoints and crash recovery

A killed run continues where it stopped. Finished work is not repeated. The approach follows Omega
cookbook 39, *Crash-safe workflow*, with SQLite in place of a file.

## Two layers

| Layer | Saved | Purpose |
| --- | --- | --- |
| Omega workflow checkpoint | After every stage | Omega resumes at the first unfinished stage |
| Stage result | At the end of a stage, and of each attempt inside `reproduce` and `fix` | Covers a crash between the end of a stage and Omega's checkpoint, and keeps finished attempts |

Omega waits for the save before it starts the next stage. SQLite runs with `synchronous = FULL`, so a
saved checkpoint is on disk.

## What happens on restart

1. The new shift finds a run that is still marked `running` but whose process is gone. It marks that run
   `interrupted` and stores its id in `resumed_from`.
2. Jobs with the status `running` go first, before queued ones.
3. Omega resumes from the job's checkpoint. If it cannot use the checkpoint, for example after a code
   change, the workflow starts over and every finished stage returns its saved result.
4. The stage that was running when the process died runs again from a clean copy.

## Why running a stage twice is safe

| Action | Protection |
| --- | --- |
| Adding an issue to the queue | Unique on repository, issue number and base |
| Writing evidence | Unique key per job, so a repeat replaces the row |
| Changing code | Every attempt first resets the work folder to a known commit |
| Pushing the branch | The branch name belongs to one job |
| Opening the PR | An open PR for the branch is reused |

## See it work

```sh
npm start
# While the log says "engineer: Tirion is writing a fix", kill the process. Windows:
#   taskkill /F /T /PID <pid>
npm start
```

The second log shows `resuming after: input, prepare, reproduce` and goes straight to the fix. On Linux
and macOS, check that Tirion has ended before you restart, because it can outlive a killed parent.

`tests/recovery.test.ts` does the same automatically: it kills the process during the fix, resumes, and
checks that the test was not written again, that earlier evidence is unchanged, and that there is one PR.
