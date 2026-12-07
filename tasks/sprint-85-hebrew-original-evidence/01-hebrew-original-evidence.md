---
id: S85-T1
stage: 1
model_class: worker
timeout_minutes: 60
review: true
allow_protected: true
depends_on: []
allowed_paths:
  - supabase/functions/_shared/match/decide.ts
  - supabase/functions/_shared/match/match-work.ts
  - scripts/measure-links.ts
  - scripts/relink.ts
  - tests/functions/decide-hebrew-original.test.ts
  - docs/contract.md
context:
  - contract
  - architecture.testing
environment: null
verification:
  - npm run check:functions
  - npm run test:functions
  - npm run check:contract
  - python3 /home/ubuntu/operator/s55-check-diff.py
---

# Goal

`unbridged_books` (decide.ts, about line 196) means: the author's Hebrew books were listed, none matched, and at least one listed book had **no English original from any bridge**. Such a book might be this work, so the work stays unclear (strict).

The Phase 0 diagnostic (`runs/inuse-diag/phase0-report.md`) found that some of those books carry **evidence that they are not translations at all**: there's no translator on Simania, and the title isn't a set or volume.

Operator decisions (2026-12-03), quoted:
"Two requirements for the unbridged (a) rule:
- It settles a work only when EVERY unbridged book of the author is excluded by evidence (a Hebrew original, or bridged to a different work); one unexplained book keeps the work unclear.
- Validation before it counts: on the linked works (known translated), applying the rule as if they were unlinked must give ≤2% false "no translation"."
Also: "no population shrinking, no definition loosening".

**Validation already done by the planner (read-only):** 300 seeded linked works treated as unlinked.
- The rule as specified below: 1/300 = 0.33% false settles;
- the total with the baseline: 1.67%, ≤ 2%.
- In-use yield: 3 of the 23 unbridged works.

## HARD RULE (acceptance criterion)

No specific book may appear in code, tests or config:
- no real titles (English or Hebrew);
- no Simania or Hardcover ids;
- no author names;
- no allow-lists or deny-lists.

Fixtures are invented. `python3 /home/ubuntu/operator/s55-check-diff.py` must exit 0.

**Standing rule:** If the spec conflicts with an existing test, STOP and report. Don't change rules to make a test pass.

Tests never call providers or a DB.

## Change

1. **`decide.ts`:**
   - Add an optional provider to `MeasureProviders`: `translatorOf?: (simaniaId: number) => Promise<string | null>`, giving the Simania details `translator`, trimmed, or null.
   - In the book loop, a book with no bridge (today's `unbridged = true` case) is **excluded by evidence** when **all** of these hold:
     - (i) `translatorOf` is provided;
     - (ii) it returns an empty or null translator **without throwing**;
     - (iii) the book title contains **none** of the set or volume markers `מארז`, `כרכים`, `כרך`, `טרילוגיה`, `סדרה`, `קובץ`, `אוסף`. Keep these as one named constant with a comment: a set or collection is often a translation without translator metadata.
   - **The work's class is `unbridged_books` only if at least one unbridged book is not excluded.** If every unbridged book is excluded, the evidence class falls through to the existing order: `no_author_books` when `listed === 0`, otherwise `catalog_checked`. `catalog_truncated` still wins.
   - **Errors:** if `translatorOf` throws, that book is **not** excluded (it stays unexplained) and the call doesn't fail the work.
   - **`translatorOf` absent:** behaviour is exactly as today.
2. **Wiring, for parity:**
   - `scripts/measure-links.ts` providers get `translatorOf` from `bookDetails` (Simania), using the same cache as the other providers;
   - `match-work.ts` / `scripts/relink.ts` pass the same `translatorOf` wherever `decideMissedTranslation` providers are built, so relink skip evidence and measure agree.
   - Nothing else in matching changes: no new links, and proposals are unaffected.
3. **`MATCHER_VERSION`:** unchanged. This changes only evidence classification, not which links are proposed. If the reviewer finds a proposal can change, STOP and report.

## Tests (`tests/functions/decide-hebrew-original.test.ts`; invented data, fake providers)

- An author with 2 unbridged books, both with no translator and plain titles → `catalog_checked`.
- The same, but one book has a translator → `unbridged_books`.
- The same, but one book's title has a set marker → `unbridged_books`.
- `translatorOf` throws for one book → `unbridged_books`.
- `translatorOf` absent → `unbridged_books` (today's behaviour).
- All excluded and `listed === 0` can't happen (a listed book exists); truncation with all excluded → `catalog_truncated` (unchanged precedence).
- **All existing tests pass unedited**, including measure-page-bridge, measure-page-errors and measure-evidence.

## Contract

In the measure / evidence section: the Hebrew-original exclusion, its markers, the "every unbridged book" condition, and the validation figure (0.33% / 1.67% on 300 linked works).

# Acceptance criteria

1. As above.
2. The HARD RULE check exits 0, and all verification commands pass.
3. **Post-merge, by the planner:**
   - re-run the Phase 0 validation with the merged code (≤ 2% total false "no translation");
   - measure --all: strict in-use expected about −3 units (8.79% → about 8.2%), strict all reported;
   - no change in relink plan rows (dry run diff = 0 rows).
