---
id: S110-T1
stage: 1
model_class: worker
timeout_minutes: 40
review: true
allow_protected: false
depends_on: []
allowed_paths:
  - public/js/stock-coverage.js
  - public/js/where-to-get.js
  - tests/web/where-to-get.test.mjs
  - tests/functions/stock-coverage.test.ts
context:
  - architecture.frontend
  - architecture.testing
environment: null
verification:
  - npm run test:web
  - npm run test:functions
  - python3 /home/ubuntu/operator/s55-check-diff.py
---

# Goal

Fix report b28151b8. The reporter, from HaHotrim at 20 km: "why is nothing found". Operator decision, quoted:

> The empty state is misleading: it says "not found in stock within 20 km" when no place in range can be checked at all.
> - If there are no checkable places in range, say so honestly, e.g. "אין בטווח הזה מקומות שאפשר לבדוק בהם מלאי", keeping the Simania sellers link and the online buttons.
> - Keep "לא נמצא במלאי" only when places were checked and none had it.
> - Don't build a separate "stock not checked" list.

The same rule covers a failed lookup and a book without a Simania page. In both, nothing was checked, so "לא נמצא במלאי" is untrue there too.

## HARD RULE (acceptance criterion)

No specific book may appear in code, tests or config:
- no real titles;
- no ids;
- no author names;
- no allow-lists or deny-lists.

`python3 /home/ubuntu/operator/s55-check-diff.py` must exit 0. Use made-up titles in tests.

**Standing rule:** If the spec conflicts with an existing test, STOP and report. Don't change rules to make a test pass. Planner decision (2026-12-28): you may update only these empty-state text assertions in `tests/web/where-to-get.test.mjs`, which assert the old misleading text for unchecked cases:
- ~line 167 (English edition, negative id) → `cannotCheckText()`;
- ~line 291 (`simania_id: 0`) → `cannotCheckText()`;
- the empty-text assertions inside "treats rejection, timeout, unknown, and malformed data as uncached empty results" (~line 347) → `notCheckedNowText()`.

Every other assertion stays, including "validated response with no places" (~line 324), which keeps `emptyText(20)`.

## Change

### `public/js/stock-coverage.js` (new)

`export const TLV_LIBRARY_POINTS = Object.freeze([[latE4, lngE4], ...])` holds one entry per branch in `supabase/functions/_shared/tlv-libraries.ts`, in the same order, with `Math.round(lat * 10000)` and `Math.round(lng * 10000)` as integers. Add a one-line comment saying the parity test keeps it in sync with the server list.

### `public/js/where-to-get.js`

- Add option `coverage = TLV_LIBRARY_POINTS` to `createWhereToGet`. A place is checkable in range when `distanceKm(from, {lat: latE4/1e4, lng: lngE4/1e4}) <= radius` for some point.
- Export the texts. Each is followed by the existing suffix logic: `", או "` + the sellers link when `simania_id > 0`, then `"."`.
  - `emptyText(radius)` (unchanged): checked, and none in range had it.
  - `noneCheckableText(radius)` = `` `אין במרחק ${radius} ק״מ ממך מקומות שאפשר לבדוק בהם מלאי. אפשר להשיג אותו דרך הכפתורים באינטרנט למעלה` ``.
  - `notCheckedNowText()` = `"לא הצלחנו לבדוק מלאי לספר הזה כרגע. אפשר להשיג אותו דרך הכפתורים באינטרנט למעלה"`.
  - `cannotCheckText()` = `"לא ניתן לבדוק מלאי לספר הזה. אפשר להשיג אותו דרך הכפתורים באינטרנט למעלה"`.
- Order in `show(book)`:
  1. No positive `simania_id` → `cannotCheckText`, no call (as today).
  2. No coverage point within the radius → `noneCheckableText(radius)` straight away. Don't call the lookup and don't show skeletons, so a lookup isn't spent.
  3. Cached result → render it in range; if none in range → `emptyText`.
  4. Fresh lookup: when every source settled, if any source was **not** validated (rejection, timeout, unknown, malformed) and no place is in range → `notCheckedNowText()`. If all validated and none in range → `emptyText(radius)`. Places in range always render as today.
- Keep the `↑` icon span, the `.where-empty` class and the `.where-empty-sellers` link exactly as now.

### `tests/functions/stock-coverage.test.ts` (new, Deno)

Import `TLV_LIBRARY_POINTS` from `../../public/js/stock-coverage.js` and `TLV_LIBRARIES` from the shared module. Assert the same length, and for each index that `[Math.round(lat*1e4), Math.round(lng*1e4)]` equals the point.

## Tests (add, `tests/web/where-to-get.test.mjs`)

1. Origin about 80 km from every coverage point (inject `getLocation` and `coverage: [[320000, 348000]]`), radius 20 → `noneCheckableText(20)` with the sellers link, `callFunction` never called, no skeleton.
2. The same origin at radius 100 → the lookup is called.
3. All sources validated with no place in range → `emptyText`.
4. A rejected lookup → `notCheckedNowText()` with the sellers link.
5. A non-positive id → `cannotCheckText()` without the sellers link.

# Acceptance criteria

1. As above. All verification passes, and the HARD RULE check exits 0.
2. **Post-merge, by the planner:** real E2E at 390 px standalone:
   - HaHotrim (החותרים) at 20 km → `noneCheckableText` with no lookup request;
   - Tel Aviv at 20 km → places;
   - a 500 endpoint → `notCheckedNowText`;
   - an English edition → `cannotCheckText`.
