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

# Acceptance criteria

1. `rematch-incremental.test.ts`, with fakes and a fixture history, takes 5 works:
   - one new;
   - one whose latest result is a timing class;
   - one with an old matcher version;
   - one 40 days old;
   - one fresh and final.
   With `--incremental`, exactly the first four run, and the `why` counts are 1/1/1/1. With `--max-age-days 60`, the 40-day work is skipped. Without the flag, all 5 run.
2. With `--in-use`, a fake `loadWorks` receives the in-use option and only in-use works run, and the summary has `"population":"in_use"`; `--in-use --hebrew` is rejected.
3. Existing tests pass, and all verification commands pass.
