---
id: S54-T9
stage: 8
model_class: worker
timeout_minutes: 60
review: true
allow_protected: true
depends_on:
  - S54-T8
allowed_paths:
  - scripts/lib/prod-db.ts
  - scripts/rematch-cached.ts
  - scripts/measure-links.ts
  - docs/architecture/matching.md
  - tests/functions/in-use-population.test.ts
  - tests/functions/measure-links.test.ts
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
    node -e "const fs=require('fs');const p=fs.readFileSync('scripts/lib/prod-db.ts','utf8');if(!/export function inUseWorkIds/.test(p))throw new Error('inUseWorkIds export');for(const f of ['scripts/rematch-cached.ts','scripts/measure-links.ts'])if(!fs.readFileSync(f,'utf8').includes('inUseWorkIds'))throw new Error(f+' must use inUseWorkIds');if(!fs.readFileSync('docs/architecture/matching.md','utf8').includes('in_use_by_source'))throw new Error('doc line')"
---

# Goal

Give `rematch:cached --in-use` and `measure:links` (default mode) **one shared in-use population**. Spend few tokens.

Today the two scripts disagree:
- `loadWorks` in `scripts/rematch-cached.ts` uses non-dismissed recommendations plus genre recommendations.
- `loadInUseWorks` in `scripts/measure-links.ts:544` uses all recommendations (dismissed included), genre recommendations and works of shelved editions.
So the daily `--incremental --in-use` misses shelved English-only works. Shelved books matter most: readers own them.

1. **Shared definition.** In `scripts/lib/prod-db.ts`, export `inUseWorkIds(sql)`: a SQL fragment (a `with` CTE or a subquery usable inside other queries) yielding `work_id` and `source`, where `source` is one of:
   - `shelf`: `shelf_books` → `editions.work_id` (non-null);
   - `rec`: `recommendations` with `dismissed = false`;
   - `genre`: `genre_recommendations`.
   A work may appear under several sources. Dismissed recommendations are not in use.
2. **Use it in both scripts.** `loadWorks` (with `--in-use`) and `loadInUseWorks` select through `inUseWorkIds`. Don't copy the joins.
3. **Visible population.** The `measure:links` default summary adds `"in_use_by_source": {"shelf": n, "rec": n, "genre": n}`, counting distinct works per source, so a work can count in more than one. The `rematch:cached --in-use` summary adds the same field.
4. **Doc line.** In `docs/architecture/matching.md`, add one sentence by the incremental-runs paragraph:
   - `--in-use` and `measure:links` share the in-use population (shelved works, non-dismissed recommendations, genre recommendations);
   - the summaries report `in_use_by_source`.
   If the paragraph says the population is something else, correct it.

# Acceptance criteria

1. `in-use-population.test.ts` (fake SQL / fixture rows):
   - an English-only work whose only use is an English edition on a shelf is in the population for both `rematch:cached --in-use` and `measure:links`;
   - a work with only a dismissed recommendation is in neither;
   - `in_use_by_source` counts are right when a work is both shelved and recommended.
2. Existing tests pass. Update a measure test only where the population changed because dismissed recommendations no longer count, and say so in the report.
3. All verification commands pass.
