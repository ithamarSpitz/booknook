---
id: S86-T1
stage: 1
model_class: worker
timeout_minutes: 60
review: true
allow_protected: true
depends_on: []
allowed_paths:
  - supabase/functions/_shared/match/decide.ts
  - supabase/functions/_shared/match/match-work.ts
  - supabase/functions/_shared/match/nli-names.ts
  - scripts/measure-links.ts
  - scripts/relink.ts
  - tests/functions/decide-nli-zero.test.ts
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

`no_author_books` (decide.ts, the final evidence ternary, `listed === 0`) means: a Hebrew author name is known, but the Simania author listing returned 0 books. It counts as strict, with weight 1.

The existing NLI-zero evidence (`nli.records === 0 && nameGuardOk(englishAuthor)` → `no_hebrew_editions`, decide.ts ~line 116) runs **only when no Hebrew name was resolved**. When names exist and Simania lists nothing, NLI is never asked whether any Hebrew edition exists.

**Planner probe P1** (read-only, 2026-12-04, `runs/probes-p123/p1.json`):
- **In-use:** all **6/6** in-use `no_author_books` works have **0 NLI Hebrew-language records**, for the English name and for every resolved Hebrew name.
- **Validation:** on 300 seeded linked works (known to have Hebrew editions), the same "NLI 0" test was true for **1/300 (0.33%)**.

Operator decisions (2026-12-04, 2026-12-08), quoted:
- "P1 evidence goes into S-B as drafted: Simania 0 AND NLI 0 Hebrew records for the English name and every resolved Hebrew name → `no_hebrew_editions`. It's a fallback only and never overrides an existing result. Validation 0.33% is accepted. List-bridging stays out (3/100 false settles)."
- The user's rule for fallbacks, via the operator: "They run only when the existing path came up empty … They never override or reorder an existing result."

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

1. **`nli-names.ts`:** export a small helper, `nliHebrewRecordCount(name: string): Promise<number>`.
   - It runs the same SRU request as `fetchNliAuthor`, with the query `alma.creator all "<name>" AND alma.language==heb`, where `<name>` is the cleaned Hebrew name, using the same quote/whitespace cleaning as `cleanNliValue` or its local equivalent.
   - It returns `numberOfRecords`.
   - It throws on HTTP or parse errors, like `fetchNliAuthor`.
2. **`decide.ts`:**
   - Add an optional provider to `MeasureProviders`: `nliHebrewRecords?: (name: string) => Promise<number>`.
   - **The fallback** runs only where the result would be `no_author_books`, i.e. after the listing, with `truncated === false`, `unbridged === false` and `listed === 0`. Before returning `no_author_books`, check:
     - (i) `nameGuardOk(englishAuthor)`;
     - (ii) `providers.nliAuthor` is present and `(await providers.nliAuthor(englishAuthor)).records === 0`. It's memoised, so if it was already called above, reuse that result; don't call it twice;
     - (iii) `providers.nliHebrewRecords` is present and returns `0` for **every** resolved Hebrew name.
     - If all three hold → `no_hebrew_editions`; otherwise `no_author_books`, as today.
   - **Errors:** if any of these NLI calls throws, the class stays `no_author_books`. The work doesn't fail, and the throw doesn't propagate.
   - **`nliHebrewRecords` absent:** behaviour is exactly as today.
   - **Nothing else changes:**
     - `catalog_checked`, `unbridged_books`, `catalog_truncated`, `missed` and the existing no-name NLI branch are untouched;
     - the order of the evidence ternary is unchanged;
     - no new links, and proposals are unaffected.
3. **Wiring, for parity:**
   - `scripts/measure-links.ts` providers get `nliHebrewRecords`, through the same cached fetch as `nliAuthor`;
   - `match-work.ts` / `scripts/relink.ts` pass it wherever `decideMissedTranslation` providers are built, as S-A did for `translatorOf`. In matcher capture mode, wrap it with the `"nli"` failure capture, like `nliAuthor`.
4. **`MATCHER_VERSION`:** unchanged, because this is evidence classification only. If the reviewer finds a proposal can change, STOP and report.

## Tests (`tests/functions/decide-nli-zero.test.ts`; invented data, fake providers)

1. Hebrew names resolved, the listing returns 0, English NLI records 0, Hebrew NLI 0 for all names → `no_hebrew_editions`.
2. The same, but one Hebrew name has NLI records > 0 → `no_author_books`.
3. The same, but English NLI records > 0 → `no_author_books`.
4. The same, but `nameGuardOk` fails (an initial-only token, e.g. "A. B. Invented") → `no_author_books`.
5. `nliHebrewRecords` throws → `no_author_books`, not failed.
6. `nliHebrewRecords` absent → `no_author_books` (today's behaviour).
7. **Not a fallback case:** the listing returns books (`catalog_checked`, or unbridged) → `nliHebrewRecords` is never called (spy).
8. Truncated → `catalog_truncated`, and `nliHebrewRecords` is never called.
9. **All existing tests pass unedited,** including decide-hebrew-original (S-A), measure-evidence and measure-page-*.

## Contract

In the measure / evidence section: the NLI-zero fallback for `no_author_books`, its three conditions, "fallback only", and the validation figure (0.33% on 300 linked works).

# Acceptance criteria

1. As above.
2. The HARD RULE check exits 0, and all verification commands pass.
3. **Post-merge, by the planner:**
   - rerun the Phase 0 validation with the merged code: total false "no translation" ≤ 2% (it's 1.67% after S-A; at most +0.33% expected);
   - measure: strict in-use expected about −5.8 units (8.19% → about 7.0%), strict all reported;
   - full dry relink: 0 plan rows.
4. **Extra provider calls:** only for `no_author_books` works. 1 memoised English NLI query plus 1 NLI query per Hebrew name (about 2–3 per work; about 132 works in all, 6 in-use).

# Not in this sprint (needs a probe first)

**Author-name variants** (plan §3a: transliteration-skeleton variants, retrying the Simania listing per variant, capped) and **plan §4 for `no_hebrew_author`** (the NLI authority 4xx names) haven't been probed. P2 (Wikipedia/Wikidata names) found 0/4. A read-only variant probe would come first if the operator wants it.
