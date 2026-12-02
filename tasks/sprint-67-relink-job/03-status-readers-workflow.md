---
id: B1-T3
stage: 3
model_class: worker
timeout_minutes: 45
review: true
allow_protected: true
depends_on:
  - B1-T2
allowed_paths:
  - supabase/functions/_shared/catalog.ts
  - supabase/functions/_shared/english.ts
  - supabase/functions/book-details/index.ts
  - supabase/functions/recommendations/index.ts
  - supabase/functions/match-by-author/index.ts
  - supabase/functions/link-edition/index.ts
  - supabase/functions/add-book/index.ts
  - public/js/data.js
  - public/js/recs.js
  - public/js/add-book.js
  - .github/workflows/relink.yml
  - tests/functions/unlinked-status.test.ts
  - tests/web/unlinked-status.test.mjs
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

Two things:
1. **The app must handle the new `unlinked` status safely.**
2. **A scheduled workflow must run the relink job in dry mode.**

Operator decision (2026-12-02), quoted: "Check every place the app reads that status (switches, UI labels, filters) so an unknown value can't break a card, and include that in B1. Only the relink job may move a work out of `unlinked`, and only by the shared decision under a newer MATCHER_VERSION."

These are app changes. They reach users only when the user merges to main and deploys.

Operator decision on DB credentials (2026-12-02), quoted: "Dry mode opens the DB only through `openProdDb({ readOnly: true })` (a read-only transaction, as measure does). A test asserts that dry never requests a writable connection. Live mode connects only with a dedicated env pair (e.g. `RELINK_DB_USER` / `RELINK_DB_PASSWORD`, for the relink_job role). It must refuse (exit 2, before connecting) if those are absent. Never the admin `TORIMITOR_DB_PASSWORD`. relink.yml (dry) may keep the existing secret for now, since dry is read-only by construction. Add a comment that it moves to the read-only role once the user sets its password."

## HARD RULE (acceptance criterion)

No specific book may appear in code, tests or config:
- no real titles (English or Hebrew);
- no Simania or Hardcover ids;
- no author names;
- no allow-lists or deny-lists.

`python3 /home/ubuntu/operator/s55-check-diff.py` must exit 0.

**Standing rule:** If the spec conflicts with an existing test, STOP and report. Don't change rules to make a test pass.

## Change

1. **Every reader of `resolve_status`:** today that is `_shared/catalog.ts`, `_shared/english.ts`, `book-details`, `recommendations`, `match-by-author`, `link-edition`, `add-book`, `public/js/data.js`, `public/js/recs.js` and `public/js/add-book.js`. Re-grep to confirm the list.
   - **`ensureResolved` / any re-resolve:** `unlinked` is **never** retried. It is treated like a resolved status that has no work.
   - **`link-edition` / `match-by-author` / add-book:** they must not set a work on an `unlinked` edition. Only the relink job does, so they leave it as is.
   - **Cards, labels, filters and recommendations:** `unlinked` renders exactly like an edition with no work (`work_id` null). It never throws, never shows a raw status, and is never treated as pending.
   - **Unknown statuses in general:** any switch over the status gets a safe default branch, the same as no work.
2. **`.github/workflows/relink.yml`:**
   - **Triggers:** `schedule` weekly, plus `workflow_dispatch`. It runs `npm run relink:run -- --mode dry` with the same env-file pattern and secrets as `rematch-measure.yml`.
   - **Live is impossible in this workflow:** no `RELINK_MODE` and no `--mode live` anywhere in the file. The live job is a later, user-approved change.
   - **Artifact:** it uploads the run's dir (plan + report), with 30 days' retention.
   - **Limits:** `timeout-minutes: 340`, and the `--min-hardcover 1500` headroom.
   - **DB secret:** dry may keep the existing DB secret for now, since it is read-only by construction (`openProdDb({ readOnly: true })`). Add a YAML comment next to it saying it moves to the read-only role once the user sets that role's password.
   - **Note:** a `schedule` trigger only runs from the default branch, so nothing runs until the user merges.

## Tests

- **Deno:**
  - `ensureResolved` on an `unlinked` edition makes zero provider calls and returns it unchanged;
  - `link-edition` refuses to change an `unlinked` edition;
  - recommendations treat it as having no work.
- **Web:** a card with `resolve_status: "unlinked"` and `work_id: null` renders like a no-work card; an unknown status string doesn't throw.
- **Workflow:** a static check that `relink.yml` contains no `RELINK_MODE`, no `RELINK_DB_` and no `--mode live`, and has the read-only-role comment.

All existing tests pass unedited.

## Contract

The `unlinked` status in the status table, and the reader rule.

# Acceptance criteria

1. As above.
2. The HARD RULE check exits 0, and all verification commands pass.
3. Nothing is deployed by this task.
