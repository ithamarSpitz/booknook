---
id: S60-T3
stage: 3
model_class: worker
timeout_minutes: 45
review: true
allow_protected: true
depends_on:
  - S60-T2
allowed_paths:
  - scripts/measure-links.ts
  - tests/functions/measure-cache-isolation.test.ts
  - docs/contract.md
context:
  - contract
  - architecture.testing
environment: null
verification:
  - npm run check:functions
  - npm run test:functions
  - npm run check:contract
  - python3 /home/ubuntu/operator/s55-check-diff.py
---

# Goal

After S60-T2 merged, `npm run test:functions` fails in the main checkout but passed in the harness worktree. The failing test is `measure-page-errors.test.ts` → "rate rule: more than 1% after 100 fetches stops the run" (expects exit 5, gets 0).

**The cause:** `main` in `scripts/measure-links.ts` resolves its cache dir with `resolveCacheDir(args, Deno.env)` (from `scripts/lib/run-dirs.ts`). Without `--cache-dir` or `--no-cache`, that is the real `<runs dir>/cache`. S60-T2 then derives a default `pageCached` from that dir with `isCachedFresh(simaniaPageUrl(id), { dir: cacheDir })`. So a test that calls `main` reads the developer's real provider cache. A real cached entry for an id that a test also invents makes that page "cached", so it isn't counted as a live fetch, and the test's result depends on the machine. The harness worktree has no `runs/cache`, which is why it passed there. The test itself is correct.

Operator decision (2026-12-01), quoted: "approve S60-T3 as proposed, and push after it merges, so we never push a red suite. Add a second guard to T3: the test suite must never resolve the real runs/cache. With no cache dir given, measure's test-path deps use none (or a temp dir), so a future test can't leak either."

## HARD RULE (acceptance criterion)

No specific book may appear in code, tests or config:
- no real titles (English or Hebrew);
- no Simania or Hardcover ids;
- no author names;
- no allow-lists or deny-lists.

Fixtures are invented. `python3 /home/ubuntu/operator/s55-check-diff.py` must exit 0.

**Standing rule:** If the spec conflicts with an existing test, STOP and report. Don't change rules to make a test pass. No existing test may be edited; the failing test above must pass **unedited**.

## Change (measure-links.ts only)

1. **Cache-dir resolution becomes a dependency.** Add `resolveCacheDir: (args: string[], env: { get(name: string): string | undefined }) => string | null` to `RunDeps`.
   - **`runDefaults` (the test path):** returns the `--cache-dir <dir>` value when it is given, and `null` otherwise. It never falls back to `<runs dir>/cache`. `--no-cache` → `null`.
   - **`cliOverrides()` (the CLI entry):** the existing `cacheDir` from `run-dirs.ts`, so CLI behaviour is unchanged: `<runs dir>/cache` by default, `--cache-dir`, `--no-cache`.
   - `main` uses `deps.resolveCacheDir(args, Deno.env)` everywhere it used `resolveCacheDir(args, Deno.env)`: the `cachedFetch` wrap and the `pageCached` default.
2. **`pageCached` default.** When `deps.pageCached` is not set:
   - with a resolved cache dir, it stays `isCachedFresh(simaniaPageUrl(id), { dir })`, as today;
   - with no cache dir, every page is live (`false`), and no file is read.

   Planner note for the operator's read: the proposal said "move the default pageCached into cliOverrides()". `cliOverrides()` takes no args, but the cache dir depends on the run's args (`--cache-dir`, `--no-cache`). So the resolver moves to `cliOverrides()` instead of `pageCached` itself. The effect is the same: the CLI keeps the real cache, and the test path never touches it.
3. **Unchanged:**
   - every CLI behaviour, including the summary fields, exit codes, cap, spacing, memo and stop rules;
   - `run-dirs.ts`, `provider-cache.ts`, and every non-cache path.
   - The run-history recorder's use of the runs dir is out of scope; leave it.

## Tests (new file `measure-cache-isolation.test.ts`; invented ids; stubbed fetch, fs and providers only, no network)

- `runDefaults.resolveCacheDir`:
  - `["--all"]` → `null`, even with `BOOKNOOK_RUNS_DIR` set in the env;
  - `["--all", "--cache-dir", "<tmp>"]` → `<tmp>`;
  - `--no-cache` → `null`.
- `cliOverrides().resolveCacheDir`:
  - `["--all"]` with `BOOKNOOK_RUNS_DIR=/some/dir` → `/some/dir/cache`;
  - `--no-cache` → `null`.
- **Main on the test path reads no cache:** with `deps` from the harness pattern (no `pageCached`, no `--cache-dir`), every page counts as live (`page_fetches === page_calls` for distinct ids). Use a `resolveCacheDir` spy to check that main called it and got `null`.
- **The wiring still works with a dir:** with `--cache-dir <Deno.makeTempDir()>` holding a fresh entry stored through `cachedFetch` (stub fetch), that page counts as cached (`page_fetches` is one less than `page_calls`).

All existing tests pass unedited, including the S60-T1 rate-rule test, in **both** the worktree and a checkout that has a real `runs/cache`.

## Contract

In the measure section, one line: the test path (`runDefaults`) never resolves the default runs cache. Only the CLI entry does, via `cliOverrides()`.

# Acceptance criteria

1. No test can resolve the real `runs/cache` through `main` unless it passes `--cache-dir` itself. The CLI keeps today's cache behaviour.
2. The S60-T1 rate-rule test passes unedited. All existing tests pass unedited.
3. The HARD RULE check exits 0, and all verification commands pass.
