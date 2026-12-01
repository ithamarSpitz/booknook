---
id: S64-T1
stage: 1
model_class: hard_worker
timeout_minutes: 60
review: true
allow_protected: true
depends_on: []
allowed_paths:
  - scripts/lib/page-provider.ts
  - scripts/measure-links.ts
  - tests/functions/page-provider.test.ts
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

`scripts/measure-links.ts` `main` builds two run-scoped providers inline:
- **The page provider closure (S59, S60):** the live-only cap, the 1000 ms page spacing, the per-run memo, the `pageCached` probe, and the 5xx stop rules.
- **The NLI author memo (S61).**

S64-T2 wires the same two providers into `rematch-cached`. So that rematch reuses this code and doesn't copy it, this task **moves both into one shared module** with **no behaviour change** for measure.

Operator decision (2026-12-01), quoted: "rematch-cached uses the SAME shared code measure uses: the page original as a third bridge, with the S60 live-only cap, memo, stop rules and honest UA; NLI names after the empty name list; both CLI-only, through the same title rules, duplicate guard and author check. … No new matching rules, only reuse."

## HARD RULE (acceptance criterion)

No specific book may appear in code, tests or config:
- no real titles (English or Hebrew);
- no Simania or Hardcover ids;
- no author names;
- no allow-lists or deny-lists.

Fixtures are invented. `python3 /home/ubuntu/operator/s55-check-diff.py` must exit 0.

**Standing rule:** If the spec conflicts with an existing test, STOP and report. Don't change rules to make a test pass.

## Change

1. **New module `scripts/lib/page-provider.ts`:**
   - `createPageProvider({ rawPage, pageCached, pageCap, spacingMs, now?, sleep?, warn })` returns `{ provider: (id) => Promise<{ title: string } | null>, stats: () => { page_fetches, page_calls, page_errors } }`.
   - The behaviour is **exactly** today's closure in measure `main`:
     - per-run memo by id; rejections are not memoised;
     - `pageCached` probe first; cache hits skip the cap and the spacing;
     - the live cap throws `PageCapError`;
     - spacing applies to live fetches only;
     - a `PageServerError` counts in `page_errors`, logs the `simania_page_error` warn line through `warn`, and returns null;
     - the consecutive and rate stop rules throw `PageErrorsError`, and a live success resets the consecutive count;
     - every other error is rethrown.
   - `createNliAuthorMemo(nliAuthor)` returns a per-run memo by English name. Rejections are not memoised. This is exactly today's measure memo.
   - **Move** `PageBlockedError`, `PageCapError`, `PageErrorsError`, `PageServerError`, `fetchPageOriginal` and the page constants into the module, or have the module import them. Choose so that existing `import { … } from "../../scripts/measure-links.ts"` in tests keep working **unedited**: measure keeps re-exporting every name tests import today.
2. **`scripts/measure-links.ts` `main`** uses `createPageProvider` and `createNliAuthorMemo` in place of the inline code. Its summary fields, warn and error lines, exit codes (3, 4, 5) and the `pageCached` default (S60-T3: only from a resolved cache dir) are byte-for-byte as today.

## Tests (new file `page-provider.test.ts`; invented ids; stubbed fetch/fs only)

Unit tests of `createPageProvider`:
- **Memo:** two calls for one id give one raw call. A rejected call isn't memoised.
- **Cache:** a cached id costs nothing against the cap or the spacing.
- **Cap:** throws `PageCapError` at the live cap.
- **5xx:** one 5xx gives null, `page_errors` 1 and a warn line. 3 consecutive → `PageErrorsError`. More than 1% after 100 live fetches → `PageErrorsError`.
- **Reset:** a cached success between live 5xx responses does **not** reset the consecutive count.
- **Other errors:** a block error is rethrown untouched.

Plus `createNliAuthorMemo`: one call per name, and rejections aren't memoised.

**All existing measure tests pass unedited:** `measure-page-*`, `measure-page-errors`, `measure-cache-isolation`, `measure-nli-names` and the rest.

## Contract

One line in the measure section: the page provider and the NLI memo live in `scripts/lib/page-provider.ts` and are shared with rematch (S64).

# Acceptance criteria

1. Measure behaviour is unchanged; every existing test passes unedited.
2. The HARD RULE check exits 0, and all verification commands pass.
