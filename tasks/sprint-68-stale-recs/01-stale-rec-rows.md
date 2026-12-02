---
id: S68-T1
stage: 1
model_class: worker
timeout_minutes: 45
review: true
allow_protected: true
depends_on: []
allowed_paths:
  - public/js/data.js
  - public/js/recs.js
  - tests/web/data.test.mjs
  - tests/web/recs.test.mjs
  - tests/web/stale-rec-rows.test.mjs
  - docs/contract.md
context:
  - contract
  - architecture.testing
environment: null
verification:
  - npm run check:functions
  - npm run test:functions
  - npm run test:web
  - npm run check:contract
  - python3 /home/ubuntu/operator/s55-check-diff.py
---

# Goal

`recommendations` and `genre_recommendations` store their own `(work_id, simania_id)` snapshot from generation time. After the relink job unlinks or relinks an edition (S67), a stored row can still pair a work with a Hebrew edition that is no longer linked to it. The row keeps showing that edition until the next refresh.

This sprint makes the readers ignore such a stale pairing. It is a **hard prerequisite for `RELINK_MODE=live`** (relink plan, live-rollout item 3).

Operator decisions (2026-12-02), quoted:
- "(b) as a follow-up that's a hard prerequisite for RELINK_MODE=live. Make (b) cover both genre_recommendations and recommendations: a row whose edition's current work_id ≠ the row's work_id renders as english-only, or is dropped at read. The pinned-select change in data.test.mjs is approved as a named change in that follow-up."
- Earlier: "after a live run with unlinks/relinks, the affected works' recommendation and genre rows are refreshed, or excluded by a general rule (e.g. recs whose (work_id, simania_id) no longer matches editions are dropped at read or refresh time)."

## HARD RULE (acceptance criterion)

No specific book may appear in code, tests or config:
- no real titles (English or Hebrew);
- no Simania or Hardcover ids;
- no author names;
- no allow-lists or deny-lists.

Fixtures are invented. `python3 /home/ubuntu/operator/s55-check-diff.py` must exit 0.

**Standing rule:** If the spec conflicts with an existing test, STOP and report. Don't change rules to make a test pass. The only exception is the named change below.

## Change

1. **`public/js/data.js` `loadGenreShelves`:**
   - Add `work_id` to the embedded `editions (…)` select, keeping title, author and cover_url.
   - **Unknown is not stale (planner fix after review):** when the embedded `editions` object has **no** `work_id` key (undefined), the pairing is unknown and the row renders exactly as today. The real select always returns the key (value or null), so in production every row is checked. Existing mapping fixtures that predate this field stay valid **unedited**.
   - When a row has a `simania_id` and its embedded `editions` object **has a `work_id` key** whose value is not equal to the row's `work_id` (an explicit `null`, as after an unlink, or another work's id), render the row **as english-only**: the same shape as a row with `simania_id === null` (`english_only: true`, no Hebrew edition fields). The work data, position and genre are unchanged.
2. **`public/js/recs.js` `loadStoredRecommendations`:** the same rule. Add `work_id` to the embedded `editions (…)` select. A stale pairing renders as the english-only card shape this module already uses for rows without a Hebrew edition.
3. **Unchanged:**
   - a row whose edition's `work_id` equals the row's `work_id` renders exactly as today;
   - nothing is written, deleted or refreshed by these readers;
   - server functions are untouched.

## Existing tests (named planner change, approved)

**`tests/web/data.test.mjs`:** the assertion that pins the genre-shelves select string (around line 389, `editions (title, author, cover_url)`) is updated to the new select with `work_id` inside `editions (…)`. **Only that one pinned string changes.**
- No mapping fixture in `data.test.mjs` or `recs.test.mjs` is edited. The unknown-key rule above keeps them valid.
- `recs.test.mjs` doesn't pin the recs select, so it is **not edited at all**.
- Any other existing-test failure: STOP and report.

## New tests (`tests/web/stale-rec-rows.test.mjs`; invented rows)

- **Genre:**
  - a row whose edition `work_id` equals the row's renders with the Hebrew edition, as today;
  - an edition `work_id` of null renders english-only;
  - an edition `work_id` of another work renders english-only;
  - a row with `simania_id` null is unchanged;
  - an `editions` object without a `work_id` key renders exactly as today (unknown, not stale).
- **Stored recommendations:** the same four cases.

All other existing tests pass unedited.

## Contract

In the recommendations/genre section: stored rows are shown with their Hebrew edition only while that edition is still linked to the row's work; otherwise they are shown as english-only.

# Acceptance criteria

1. As above. Only the named pinned-select change(s) are made.
2. The HARD RULE check exits 0, and all verification commands pass.
3. This is an app change: it reaches users only when the user merges and deploys.
