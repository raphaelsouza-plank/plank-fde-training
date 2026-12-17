# Unit test speed

Where `pnpm test:unit` spends its time, and what made it faster. Bottom line: almost all
of it was each test file starting its own in-memory database, which ran Postgres's
`initdb` from scratch in every file. Each file now loads one empty database made once
before the run, and the files run in worker threads instead of a child process each.
Every test still runs, and every file still gets a database of its own.

## Where the time went

Measured on the 120 unit files (the video tests left out, as in CI's main job), with
Vitest's per-file diagnostics and a timer around `open()` in `src/lib/db.ts` (both
removed after measuring). Times are added up across files that run in parallel, so they
are CPU-bound work, not wall time.

| Cause                | Before                                                                                                | After                |
| -------------------- | ----------------------------------------------------------------------------------------------------- | -------------------- |
| Database start-up    | 41 files open one, 2.0 s each on average: 83 s of 102 s of test time                                  | 0.24 s each: 10 s    |
| Imports              | 25 s, about 0.2 s a file; the slowest files (the Inngest workflows first) 0.5 to 0.8 s                | 19 s                 |
| Real timers          | investigation 1.7 s, voice line 0.9 s, agent 0.6 s: deadline tests that wait on purpose, using no CPU | the same, on purpose |
| Files over 2 seconds | 34                                                                                                    | 1                    |

- **Database start-up** was the cause. `initdb` takes about half a second of CPU alone
  and 2 seconds with every file starting at once. The slow single test of each of those
  files (the investigation's first, the chat command printing an investigation, the
  watch's alerts) was simply the first one to touch the database.
- **Imports** are spread thin, about 0.2 s a file, with no single module worth cutting.
- **Real timers** in the investigation, voice line and agent tests check deadlines and
  time limits, so they must wait. They add about 3 seconds to their files but spend no
  CPU, so with files running in parallel they hardly move the total. Faking them would
  test less, so they stay.

## What changed

1. **One empty database, loaded by every file.** `vitest.global-setup.ts` runs `initdb`
   once and saves the empty database to a temporary file. `vitest.setup.ts` wraps
   `PGlite` so that a `memory://` database loads that file instead of running `initdb`.
   `src/lib/db.ts` is unchanged and still creates the schema when a file opens its
   database, so each file starts from the same empty database, whatever other files
   wrote. The first tests in `src/lib/db.test.ts` check that: the file's database was
   loaded from the saved one (a comment the setup puts on it), so losing the speed-up
   fails a test; every table is empty when the file starts; and a new database has
   none of the tables or rows another one has.
2. **Worker threads.** The unit project runs with `pool: "threads"`, so a file no longer
   pays for starting a Node process. Each file still gets its own module graph.

## Before and after

`pnpm test:unit` with `SKIP_VIDEO_TESTS=1`, three runs each, on a 10-core Mac:

| Setup                                 | 4 workers (like CI) | CPU (user)   | All 10 cores |
| ------------------------------------- | ------------------- | ------------ | ------------ |
| Before (a process per file, `initdb`) | 28 to 35 s          | 175 to 207 s | 17.7 s       |
| Saved empty database only             | 16 to 17 s          | 89 to 94 s   | 12.7 s       |
| Worker threads only                   | 20 to 21 s          | 100 to 106 s | not measured |
| Both                                  | 11 to 12 s          | 48 to 52 s   | 7.0 s        |

The Unit tests step in CI took 64 seconds when the ticket was written and 69 seconds on
main just before the change.
