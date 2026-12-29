---
id: S116-T2
stage: 2
model_class: worker
timeout_minutes: 30
review: true
allow_protected: false
depends_on: [S116-T1]
allowed_paths:
  - supabase/functions/where-to-get/index.ts
  - tests/functions/where-to-get.test.ts
  - scripts/lib/stock-worker.ts
  - tests/functions/stock-worker.test.ts
  - public/js/where-to-get.js
  - tests/web/where-to-get.test.mjs
  - docs/stock-worker.md
context:
  - architecture.functions
  - architecture.testing
environment: null
verification:
  - npm run check:functions
  - npm run test:functions
  - npm run test:web
  - python3 /home/ubuntu/operator/s55-check-diff.py
---

# Goal

Fix report b28151b8, part 2. S116-T1 makes the Haifa/Tirat lookup read every result page and every matching record, so a lookup can now take up to 15 s. This task does three things around that lookup:

- keeps library availability fresher;
- lets the card wait long enough for the longer lookup;
- logs catalog branches the app does not know, instead of dropping them silently.

Operator decisions, quoted:

> Library ok-cache 6h→1h.
> Branch mapping: confirm the 3 unmapped names really are libraries outside this catalog (not a mapping miss). If any mapped book-holding branch lacks address/coords, add it; if truly uncatalogued, document it, don't silently drop.

Planner finding: across about 250 sampled catalog items, only the 15 Haifa branch headings already in `BRANCHES` ever hold copies. The city's count of 18 libraries includes libraries that are not in this catalog. The `unmapped` log below turns any future new heading into a visible signal.

## HARD RULE (acceptance criterion)

No specific book may appear in code, tests or config:
- no real titles;
- no ids;
- no author names;
- no allow-lists or deny-lists.

`python3 /home/ubuntu/operator/s55-check-diff.py` must exit 0. Use made-up titles in tests.

If a test outside `allowed_paths` fails, STOP and report.

**Standing rule:** If the spec conflicts with an existing test, STOP and report. Don't change rules to make a test pass. Tests never call the network.

## Changes

### 1. `supabase/functions/where-to-get/index.ts`

- Add `LIBRARY_OK_TTL_MS = 60 * 60 * 1000`. In the queued lookup, an `ok` cache row for `haifa-libraries` and `tirat-library` is fresh for 1 h.
- `simania-stores` keeps `OK_TTL_MS` (6 h). Unknown rows keep `UNKNOWN_TTL_MS`. Every other source is unchanged.

### 2. `public/js/where-to-get.js`

`PENDING_DELAYS_MS` becomes `[1500, 2500, 3500, 4500, 5000, 5000]`, about 22 s in total. That covers the 15 s lookup budget plus the queue time. Nothing else changes.

### 3. `scripts/lib/stock-worker.ts`

- When a lookup result carries a non-empty `unmapped` array, `serve` writes one extra `err` line: `<source> simania_id=<id> unmapped=<n> <headings joined by " | ">`.
- The cache row and its `places` are unchanged. `unmapped` is never written to `stock_cache`.
- The worker's `CatalogLookup` type must accept the optional `unmapped` field from S116-T1 (present only when non-empty). S116-T2 runs after S116-T1 has merged (stage 2).

### 4. `docs/stock-worker.md`

Add a short "Accuracy" section covering:
- Lookups read all result pages and up to 25 matching records.
- These sections are not available:
  - storage, reference and reserved shelf sections;
  - reading room;
  - lost;
  - withdrawn.
- Display (`תצוגה`) copies are lendable: a display-only copy was observed on loan.
- Library results are cached for 1 h.
- Watch the worker log for `unmapped=`, since that means a catalog branch is missing from `BRANCHES`.
- Only 15 Haifa branch headings appear in the catalog. The other city libraries are not catalogued there.

## Tests

1. `where-to-get.test.ts`:
   - a Haifa `ok` cache row 2 h old triggers a new request (a `pending` insert);
   - one 30 min old is served from cache;
   - a `simania-stores` `ok` row 2 h old is still served from cache.
2. `stock-worker.test.ts`:
   - a stubbed lookup returning `unmapped: ["סניף בדוי"]` produces exactly one `err` line containing `unmapped=1` and the heading;
   - the cache body written has no `unmapped` key;
   - with no `unmapped` key, or `unmapped: []`, no extra line.
3. `tests/web/where-to-get.test.mjs`:
   - `PENDING_DELAYS_MS` equals the new array;
   - a source that stays `pending` is retried 6 times before settling.

   If an existing test asserts the old 4-step schedule, STOP and report.

# Acceptance criteria

1. As above. All verification passes, and the HARD RULE check exits 0.
2. **Post-merge, by the planner:** a real E2E on the local stack (real worker, real catalogs, 390 px, standalone). Use a book whose branches were previously missed; it now shows those branches within the wait, with screenshots and timings.
