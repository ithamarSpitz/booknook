---
id: S115-T1
stage: 1
model_class: worker
timeout_minutes: 30
review: true
allow_protected: false
depends_on: []
allowed_paths:
  - supabase/functions/_shared/booksefer.ts
  - tests/functions/booksefer.test.ts
context:
  - architecture.functions
  - architecture.testing
environment: null
verification:
  - npm run check:functions
  - npm run test:functions
  - python3 /home/ubuntu/operator/s55-check-diff.py
---

# Goal

Fix report b28151b8: the Booksefer lookup from S114-T1 misses books whose Simania edition title carries an edition label. An example is `<title> (מהדורת 1968)`: the label is sent in the search query and is part of the title prefix match, so the store's in-stock copy is never found. Used bookstores often carry exactly these older editions.

The planner found this in the post-merge E2E. A real in-stock Booksefer book returned `ok` with no places because its edition title has a `(מהדורת …)` suffix. The S114 brief told the module to use `bookTitleForSearch`, which keeps that suffix.

Operator decision, quoted:

> Booksefer → Supabase-direct on-demand search (not a Simania seller), in-stock only, title+author match, its own address דרך העצמאות 82.

## HARD RULE (acceptance criterion)

No specific book may appear in code, tests or config:
- no real titles;
- no ids;
- no author names;
- no allow-lists or deny-lists.

`python3 /home/ubuntu/operator/s55-check-diff.py` must exit 0. Use made-up titles in tests.

If a test outside `allowed_paths` fails, STOP and report.

**Standing rule:** If the spec conflicts with an existing test, STOP and report. Don't change rules to make a test pass. Tests never call the network. Don't modify `_shared/catalog.ts` or `_shared/stock.ts`.

## Change, `supabase/functions/_shared/booksefer.ts`

- The search query becomes `encodeURIComponent(bookTitleForSearch(matchTitle(book.title)))`.
- The title-prefix match uses `normTitle(bookTitleForSearch(matchTitle(book.title)))`.
- `matchTitle` is the existing export in `_shared/catalog.ts`. It strips trailing `(…)` / `[…]` groups and a trailing ` - <edition label>`. Import it; don't copy it.
- Everything else stays as is: stock words, author rule, place, never throws.

## Tests (add to `tests/functions/booksefer.test.ts`)

1. A book titled `<made-up title> (מהדורת 1999)` → the query sent contains the title and not `מהדורת`. An in-stock result for the plain title matches.
2. `<made-up title> [כריכה רכה]` behaves the same.
3. A title without a label behaves exactly as before; the existing tests stay unchanged.

# Acceptance criteria

1. As above. All verification passes, and the HARD RULE check exits 0.
2. **Post-merge, by the planner:** the real in-stock edition-labelled book shows Booksefer in the E2E.
