---
id: S54-T3
stage: 3
model_class: hard_worker
timeout_minutes: 120
review: true
depends_on:
  - S54-T2
allowed_paths:
  - scripts/rematch-cached.ts
  - scripts/measure-links.ts
  - scripts/lib/run-out.ts
  - tests/functions/run-out.test.ts
  - tests/functions/rematch-resume.test.ts
  - tests/functions/rematch-recheck.test.ts
  - tests/functions/rematch-concurrency.test.ts
  - tests/functions/measure-links.test.ts
context:
  - contract
  - architecture.matching
  - architecture.testing
environment: null
verification:
  - npm run check:functions
  - npm run test:functions
  - >-
    node -e "const t=require('fs').readFileSync('scripts/rematch-cached.ts','utf8');for(const k of ['--out','--resume'])if(!t.includes(k))throw new Error(k)"
---

# Goal

Implement **Streaming output and resume (S54)** in `rematch:cached` (English and `--hebrew`) and `measure:links` (both its default mode and `--all --sample`). Spend few tokens, but keep the existing ordered stdout exactly as it is.

1. **`scripts/lib/run-out.ts`:**
   - an append-only JSONL writer that opens the file once and writes each line with a flush (sync write of the whole line plus `\n`);
   - `readResume(path)`, which returns `{ run_id, mode, finalIndices: Set<number> }` and ignores a truncated last line (a kill mid-write).
   A new `run_id` is `<UTC timestamp>-<8 random hex>`.
2. **`--out <file>`:** each worker writes its work's lines to the file the moment the work finishes, with `index` and `run_id` added, whatever the stdout order. The stdout ordering and buffering stay as they are.
3. **`--resume <file>`:** requires the same mode and fails with a usage error otherwise. It skips the final indices: they are not run and print nothing to stdout. The summary counts only this invocation's works, plus `"resumed": n`. `--resume` with `--apply` is a usage error.
4. **Recheck:** replace the one-at-a-time end-of-run recheck with the same worker pool (`--concurrency`) over the held indices. Output order and the `rechecked` count stay as they are. Recheck lines also go to `--out` with `"recheck":true`.

# Acceptance criteria

1. `run-out.test.ts`: lines written by the writer can be read back; a truncated last line is ignored; final vs timing lines are classified per **Timing classes (S54)**.
2. `rematch-resume.test.ts`, with fakes:
   - a run with `--out` that throws after 3 of 6 works leaves exactly 3 lines;
   - `--resume` on that file runs only the other 3 and the file then has 6 indices;
   - the final combined stdout lines, sorted by index, match a single uninterrupted run;
   - a line ending in `provider_failure` is re-run on resume;
   - mode mismatch and `--apply` are rejected.
3. The recheck tests still pass. With `--concurrency 3`, the stdout stays byte-identical to `--concurrency 1`.
4. Existing tests pass, and all verification commands pass.
