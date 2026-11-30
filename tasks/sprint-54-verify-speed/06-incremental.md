---
id: S54-T6
stage: 6
model_class: worker
timeout_minutes: 60
review: true
depends_on:
  - S54-T5
allowed_paths:
  - scripts/rematch-cached.ts
  - scripts/lib/run-history.ts
  - scripts/lib/prod-db.ts
  - scripts/report-stuck.ts
  - tests/functions/report-stuck.test.ts
  - tests/functions/rematch-incremental.test.ts
context:
  - contract
  - architecture.matching
  - architecture.testing
environment: null
verification:
  - npm run check:functions
  - npm run test:functions
  - >-
    node -e "const t=require('fs').readFileSync('scripts/rematch-cached.ts','utf8');for(const k of ['--incremental','--max-age-days','--in-use'])if(!t.includes(k))throw new Error(k)"
---

# Goal

Implement **Incremental runs (S54)** in `rematch:cached`, for English and `--hebrew`, including `--in-use` (English only; a usage error with `--hebrew`). Select it in SQL in `loadWorks`, reusing the population of `fallbackPopulationRows` (don't copy its joins by hand if an export can be shared). Spend few tokens.

- `--incremental` filters the loaded works or editions with `latestByKey` from the history, before `--offset` / `--limit`, so shards split the selected list.
- `--max-age-days <n>` (1 to 365, default 30) is only valid with `--incremental`.
- Print the `incremental` stderr line.
- `--incremental` with `--from` or `--apply` is a usage error.
- With `--in-use`, the summary line and the `incremental` line carry `"population":"in_use"` (else `"all"`), so an in-use number is never read as the total.
- Without the flag, behavior and output are unchanged.

**Trustworthy history (operator decision, 2026-11-30).** `--incremental` must never trust history from a pass that did not finish:
- **Budget stop.** When `rematch:cached` stops at the Hardcover budget floor (exit 4, English or `--hebrew`), it still writes its `runs.jsonl` line, with `"stopped":"hardcover_budget"` and `"last_index"` (the highest index reached). Works or editions the pass never reached have no history line from it, so they stay unchecked and are selected.
- **Crashed runs.** A history line whose `run_id` has no `runs.jsonl` line (the run crashed or was killed) is ignored by `latestByKey` for selection, so its keys count as unchecked. A later `--resume` of that run writes the `runs.jsonl` line with the same `run_id` at its end, and from then on its lines count.
- **report:stuck** lists partial runs (stopped or without a runs line) as `partial_runs` with their `run_id`, `stopped` and `last_index`. Their lines are not used for `first_seen` or `last_run`.

# Acceptance criteria

1. `rematch-incremental.test.ts`, with fakes and a fixture history, takes 5 works:
   - one new;
   - one whose latest result is a timing class;
   - one with an old matcher version;
   - one 40 days old;
   - one fresh and final.
   With `--incremental`, exactly the first four run, and the `why` counts are 1/1/1/1. With `--max-age-days 60`, the 40-day work is skipped. Without the flag, all 5 run.
2. Trustworthy history:
   - a budget stop after 2 of 5 works writes a runs line with `stopped` and `last_index: 1`, and a following `--incremental` selects the 3 unreached works;
   - history lines with no runs line are ignored, so those keys are selected as new;
   - after `--resume` writes the runs line, they count;
   - `report-stuck.test.ts` shows `partial_runs` and excludes their lines from the ages.
3. With `--in-use`, a fake `loadWorks` receives the in-use option and only in-use works run, and the summary has `"population":"in_use"`; `--in-use --hebrew` is rejected.
4. Existing tests pass, and all verification commands pass.
