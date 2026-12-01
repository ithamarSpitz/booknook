---
id: S64-T2
stage: 2
model_class: hard_worker
timeout_minutes: 60
review: true
allow_protected: true
depends_on:
  - S64-T1
allowed_paths:
  - scripts/rematch-cached.ts
  - scripts/measure-links.ts
  - tests/functions/rematch-page-nli.test.ts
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

`measure` now finds missed translations through two routes that `rematch-cached` lacks:
- the Simania **page original** as a third bridge (S59, S60);
- the **NLI author names** when every other name source is empty (S61).

Of the 64 works S60 and S61 newly classed `missed`, most came through one of these. Rematch never proposes them, so they can never reach the user's apply list.

Rematch already calls measure's `decideMissedTranslation` for its `author_books` route (`scripts/rematch-cached.ts`, about line 1764). This task passes it the two missing providers, reusing S64-T1's shared module.

Operator decision (2026-12-01), quoted: "rematch-cached uses the SAME shared code measure uses: the page original as a third bridge, with the S60 live-only cap, memo, stop rules and honest UA; NLI names after the empty name list; both CLI-only, through the same title rules, duplicate guard and author check. The gate is parity: on the 64 new missed, rematch dry must propose each one measure calls missed, or explain each miss by a rule difference. No new matching rules, only reuse."

## HARD RULE (acceptance criterion)

No specific book may appear in code, tests or config:
- no real titles (English or Hebrew);
- no Simania or Hardcover ids;
- no author names;
- no allow-lists or deny-lists.

Fixtures are invented. `python3 /home/ubuntu/operator/s55-check-diff.py` must exit 0.

**Standing rule:** If the spec conflicts with an existing test, STOP and report. Don't change rules to make a test pass.

## Change

1. **`RunDeps` (rematch) gets two optional deps:**
   - `pageOriginal?: (simaniaId) => Promise<{ title } | null>`;
   - `nliAuthor?: (englishName) => Promise<{ records; names }>`.

   **`cliOverrides()` only** supplies them, as `fetchPageOriginal` and `(name) => fetchNliAuthor(name)`. `runDefaults` never does, so no test can reach the network.
2. **Run-scoped wiring in rematch `main`, when the deps are set:**
   - **Page provider:** `createPageProvider` (S64-T1), with:
     - `pageCached` = `isCachedFresh(simaniaPageUrl(id), { dir })` **only when rematch resolved a cache dir**, and otherwise always false (the S60-T3 rule: no default runs cache on the test path);
     - `--page-cap <n>` (default 3000, same parser rules as measure);
     - spacing 1000 ms.
   - **NLI:** `createNliAuthorMemo`.
3. **Pass both into the `decideMissedTranslation` providers object** (rematch about line 1770) as `pageOriginal` and `nliAuthor`. Also pass `hebrewNames: (name) => rematchDeps.hebrewNames({ ...work, original_authors: [name] })`, the **full** name list, as measure uses it. Today rematch passes only the first name through `hebrewAuthor`.
4. **The author check stays the same function.** The candidate still has to pass `authorAgreesWithWork(edition.author, work.original_authors, knownNames)`.
   - **Reuse for NLI-derived names:** when the decision's names came from NLI, the Hebrew names it searched with (from `deriveNliNames`, already sound-checked) are added to `knownNames` for this check.
   - To make that possible, `decideMissedTranslation` returns `names: string[]` and `nliDerived: boolean` with `withBook`. This is an additive field; measure's behaviour is unchanged.
   - Planner note for the operator: without this, `knownNames` comes from the DB only and lacks the NLI form, so every NLI-route candidate would be rejected as `author_mismatch`. No new matching rule is added; the same `authorAgreesWithWork` runs with one more known name.
5. **Stops.** `decideMissedTranslation` rethrows `PageBlockedError`, `PageCapError` and `PageErrorsError`. Rematch `main` stops the run on them:
   - It finishes the run record with `stopped: "simania_page_blocked" | "page_cap_reached" | "simania_page_errors"` and `last_index`, the same pattern as the hardcover-budget stop.
   - It logs the same error line as measure.
   - It exits with **new distinct codes** `6` (blocked), `7` (cap) and `8` (5xx errors). Rematch already uses 3 (wikidata authors) and 4 (hardcover budget).
   - **No retry.** In `--apply` mode, a stop happens before any later work is applied, like the budget stop.
6. **Summary:** add `page_fetches`, `page_calls` and `page_errors`, and an `nli_author_calls` count, when the deps are set.
7. **Unchanged:**
   - every other route (forward, reverse, dictionary, Hebrew pass);
   - the title rules;
   - the duplicate guard, `nliEnglishMismatch` and the run-history format;
   - with no `pageOriginal` / `nliAuthor`, every result is byte-for-byte as today.

## Tests (new file `rematch-page-nli.test.ts`; invented fixtures; stubbed deps only)

- **Without the deps:** a dry run equals today's output for an author_books work.
- **Page route:** a work whose only unbridged book has a page original that agrees → an `author_books` proposal (dry). The page stub is called once per id per run (memo). A cached id doesn't count against the cap.
- **NLI route:** with the name list empty and NLI names that find the book and agree → a proposal. The author check passes through the NLI-derived name. With `records: 0` → no proposal and evidence `no_hebrew_editions`. With an NLI throw → failed, never a negative.
- **Full name list:** rematch passes the whole `hebrewNames` list, so a book found under the second name is proposed.
- **Stops:** a block → exit 6, cap → exit 7, 3 consecutive 5xx → exit 8. Each has the error line and no further works processed.
- **Wiring:** `cliOverrides()` includes `pageOriginal` and `nliAuthor`, and `runDefaults` doesn't. On the test path, no cache dir is resolved for `pageCached`.

All existing tests pass unedited.

## Contract

In the rematch section:
- the two bridges reused from measure, CLI-only;
- the full name list;
- the NLI-name author check;
- exit codes 6, 7 and 8;
- the summary fields.

# Acceptance criteria

1. As above. Without the deps, rematch is unchanged, and all existing tests pass unedited.
2. The HARD RULE check exits 0, and all verification commands pass.
3. **Post-merge parity gate, run by the planner:** a dry `rematch:cached --hardcover-id <id>` for each of the 64 S60+S61 new missed (`runs/pipeline/new-missed-ids.tsv`), on the post-S63 rules.
   - Each must give a proposal for a work measure calls `missed`, or a stated rule difference explains the miss: e.g. the duplicate guard, `nliEnglishMismatch`, the author check, or a candidate already linked elsewhere.
   - Report it per row.
