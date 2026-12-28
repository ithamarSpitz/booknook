---
id: S111-T2
stage: 2
model_class: worker
timeout_minutes: 60
review: true
allow_protected: false
depends_on: [S111-T1]
allowed_paths:
  - public/index.html
  - public/js/where-to-get.js
  - public/js/stock-coverage.js
  - public/js/card.js
  - tests/web/where-to-get.test.mjs
  - tests/web/card.test.mjs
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

Fix report b28151b8, client side. S111-T1 added `source: "evrit" | "goldmund"` to `where-to-get`; read its `types.ts` and `docs/contract.md` changes first. This task:

1. Restores the Ivrit button so it opens the book's own Ivrit page, with the Ivrit home page as fallback.
2. Adds Goldmund (a used bookstore in Haifa) as a second stock source in the "קרוב אליך, במלאי" list.

Operator decisions, quoted:

> 5) If Ivrit can't resolve a book's page, keep the button and fall back to the Ivrit home page.

Reporter's request, quoted by the operator: "Link each book's own Ivrit product page, audiobooks included." (The product page offers the digital and the audio editions.)

## HARD RULE (acceptance criterion)

No specific book may appear in code, tests or config:
- no real titles;
- no ids;
- no author names;
- no allow-lists or deny-lists.

`python3 /home/ubuntu/operator/s55-check-diff.py` must exit 0. Use made-up titles in tests.

If a test outside `allowed_paths` fails, STOP and report.

**Standing rule:** If the spec conflicts with an existing test, STOP and report. Don't change rules to make a test pass. Planner decision (2026-12-28, operator reversed the S108 removal): you may update the test "offers exactly the two store links that have addressable search results" in `tests/web/where-to-get.test.mjs` so that it asserts the three anchors `["steimatzky", "booknet", "evrit"]`, and so that `onlineLinks(book).evrit === EVRIT_HOME`. You may also add `"evrit"` to the anchor names that `fixture()` creates. Every other existing assertion stays as it is.

## Change

### `public/index.html`

In `.where-online-links`, after the booknet anchor, add:

`<a data-online="evrit" target="_blank" rel="noopener">עברית – דיגיטלי וקולי ↗</a>`

### `public/js/stock-coverage.js`

Add `export const GOLDMUND_POINTS = Object.freeze([[328101, 350009]]);`. Extend `tests/functions/stock-coverage.test.ts` so it asserts this equals `[[Math.round(GOLDMUND_PLACE.lat*1e4), Math.round(GOLDMUND_PLACE.lng*1e4)]]` from `supabase/functions/_shared/goldmund.ts`.

### `public/js/where-to-get.js`

- `export const EVRIT_HOME = "https://www.e-vrit.co.il/";`. `onlineLinks(book).evrit = EVRIT_HOME`.
- New `createWhereToGet` option `resolveEvrit` (default `null`). In `show(book)`, when `resolveEvrit` is set and `simania_id > 0`:
  - set the evrit anchor to `EVRIT_HOME` first;
  - then call `resolveEvrit(simania_id)`;
  - if it resolves to a string matching `^https://(www\.)?e-vrit\.co\.il/product/\d+(/|$)` **and** the same book is still shown, set the anchor's `href` to it.
  - Rejection, null or anything else keeps `EVRIT_HOME`. This never touches the stock list or the empty states, and it runs regardless of radius and coverage.
  - Cache resolved values per `simania_id` in module memory, so reopening a book doesn't call again.
- New `createWhereToGet` option `extraSources` (default `[]`). Each entry is `{ name, body, points }`, for example `{ name: FUNCTIONS.WHERE_TO_GET, body: { source: "goldmund" }, points: GOLDMUND_POINTS }`.
  - The existing TLV source keeps `coverage` as its points.
  - A source is **in range** when any of its points is within the radius. Only in-range sources are called, each with `{ simania_id, ...body }`, and each keeps its own list, settlement and validation, as the existing `sources` array was designed for.
  - Each source keeps its own result cache key (name plus body).
  - The S110 order becomes:
    - no in-range source → `noneCheckableText`, no calls;
    - otherwise the S110 rules apply over the called sources:
      - any not validated and no place in range → `notCheckedNowText`;
      - all validated and none → `emptyText`.
  - Places of all sources render in one distance-sorted view, or per-source lists; keep the existing DOM classes. A store place renders like a library place (name, address · distance, phone, website, navigation).
- Without `resolveEvrit` and `extraSources`, behaviour stays exactly as today, so existing tests and call counts don't change.

### `public/js/card.js`

Pass both options to `createWhereToGet`:
- `resolveEvrit: (id) => callFunction(FUNCTIONS.WHERE_TO_GET, { simania_id: id, source: "evrit" }).then((r) => r?.url ?? null)`;
- `extraSources: [{ name: FUNCTIONS.WHERE_TO_GET, body: { source: "goldmund" }, points: GOLDMUND_POINTS }]`.

If an existing `card.test.mjs` assertion counts calls and breaks because of this, STOP and report.

## Tests (add, `tests/web/where-to-get.test.mjs`)

1. `resolveEvrit` gives a product URL → anchor = that URL. Null, rejection, or a non-product or foreign URL → `EVRIT_HOME`. A slow resolve for book A that arrives after `show(B)` does not change B's anchor. Reopening A doesn't call `resolveEvrit` again. A negative id → no call, `EVRIT_HOME`.
2. `extraSources` with a point in range and TLV `coverage` out of range: only the extra source is called, with `{ simania_id, source: "goldmund" }`. A returned store place renders. An `ok` with `[]` → `emptyText`. A `500` → `notCheckedNowText`.
3. Both in range: two calls; places from both render. One validated with places and one rejected → the places render with no empty text.
4. No source in range (TLV coverage and the extra points both far) → `noneCheckableText`, zero calls.

# Acceptance criteria

1. As above. All verification passes, and the HARD RULE check exits 0.
2. With no `resolveEvrit` or `extraSources`, behaviour and call counts match today's.
3. **Post-merge, by the planner:** real E2E at 390 px standalone, from HaHotrim with three books:
   - the Ivrit button opens the book's own product page, or the home page as fallback;
   - Goldmund shows when it has the book;
   - otherwise, with Goldmund in range, the empty state is the checked one ("לא נמצא במלאי").
