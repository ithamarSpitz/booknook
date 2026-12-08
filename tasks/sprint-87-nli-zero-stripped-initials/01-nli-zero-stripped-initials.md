---
id: S87-T1
stage: 1
model_class: worker
timeout_minutes: 60
review: true
allow_protected: true
depends_on: []
allowed_paths:
  - supabase/functions/_shared/match/decide.ts
  - supabase/functions/_shared/match/nli-names.ts
  - tests/functions/decide-nli-stripped-initials.test.ts
  - tests/functions/measure-nli-names.test.ts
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

In `decideMissedTranslation` (decide.ts), the no-name branch already settles a work as `no_hebrew_editions` when no Hebrew author name was resolved, NLI returns 0 Hebrew-language records for the English name, and `nameGuardOk(englishAuthor)` holds.

When the English name contains initials, a single-letter token or a suffix, `nameGuardOk` fails, and the work stays `no_hebrew_author` (strict, weight 1). The reason is that a query with initials written verbatim can miss on formatting.

This sprint adds a fallback. In that exact case, query NLI again with those tokens **removed**. The query is broader, so a 0 is stronger evidence than the guarded one.

**Planner probe** (read-only, 2026-12-08, `runs/probes-p123/nli-auth/`):
- **The class:** of 106 all-works `no_hebrew_author` works, 65 (51 authors, 3 in-use) have NLI 0 but are blocked by `nameGuardOk`.
- **Settles:** with initials stripped, **46/65 works still return 0 (2/3 in-use)**.
- **Validation:** **all 55** linked authors (works with a Hebrew edition) whose name fails `nameGuardOk` returned stripped records > 0 → **0/55 false**. 35 of them strip to a surname alone; the shortest is 4 letters.
- **On the 300-work sample:** 1 work reaches this branch, and it isn't settled. Added false "no translation": 0.

Operator decisions (2026-12-08), quoted:
- "If it passes: draft the S87 brief exactly as you described: only in the existing no-name branch when nameGuardOk fails, stripped query = 0 Hebrew records → no_hebrew_editions; throw → unchanged. soundAgrees stays untouched, agreed."
- "Validation at exactly 2.0% is accepted, but there's no headroom left: from now on, any change that adds even one false 'no translation' on the 300-work sample is a STOP."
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

1. **`nli-names.ts`:** export `stripNameInitials(englishName: string): string`.
   - Split on whitespace and trim leading/trailing `,;` from each token.
   - Drop tokens that are:
     - initials: one or more `<letter>.`, e.g. `A.` or `A.G.` (regex `^(?:\p{L}\.)+$`, `u` flag);
     - a single letter (`^\p{L}$`);
     - a suffix: `jr`, `sr`, `ii` or `iii`, case-insensitive, with an optional trailing `.`.
   - Join the remaining tokens with single spaces. It may return `""`.
   - The removed tokens must match what `nameGuardOk` rejects. Don't change `nameGuardOk`.
2. **`decide.ts`, the no-name branch only** (`names.length === 0 && providers.nliAuthor`, nli.names empty):
   - Today: `nli.records === 0 && nameGuardOk(englishAuthor)` → `no_hebrew_editions`. Keep that as is.
   - **Add:** if `nli.records === 0` and `nameGuardOk(englishAuthor)` is **false**:
     - `stripped = stripNameInitials(englishAuthor)`;
     - if `stripped` is non-empty and differs from the cleaned English name, call `providers.nliAuthor(stripped)` (the existing memoised provider; it runs `alma.creator all "<name>" AND alma.language==heb`);
     - if its `records === 0` → `no_hebrew_editions`;
     - in every other case (stripped empty, records > 0, or the call **throws**) → fall through to today's result (`no_hebrew_author`). A throw is swallowed here, and the work must not become `failed`.
   - **Nothing else changes:**
     - `soundAgrees`, `deriveNliNames` and `nameGuardOk` are untouched;
     - the names path and the S86 NLI-zero fallback for `no_author_books` are untouched;
     - the evidence-ternary order is unchanged;
     - no new provider, so no wiring change in measure, relink or match-work;
     - no new links, and proposals are unaffected.
3. **`MATCHER_VERSION`:** unchanged, because this is evidence classification only. If the reviewer finds a proposal can change, STOP and report.

## Tests (`tests/functions/decide-nli-stripped-initials.test.ts`; invented names, fake providers)

1. **`stripNameInitials`:**
   - "A.B. Invented" → "Invented";
   - "Firstname Q. Invented" → "Firstname Invented";
   - "Firstname Invented Jr." → "Firstname Invented";
   - "J Invented" → "Invented";
   - "A. B." → "";
   - a hyphenated given name is kept whole.
2. No Hebrew names, English NLI records 0, guard fails, stripped NLI records 0 → `no_hebrew_editions`; the spy shows one call with the stripped name.
3. The same, but stripped records > 0 → `no_hebrew_author`.
4. The same, but the stripped call throws → `no_hebrew_author`, not failed.
5. The guard passes and English NLI is 0 → `no_hebrew_editions` via the existing rule; the spy shows no stripped call.
6. English NLI records > 0 (no names derived) → `no_hebrew_author`, and no stripped call.
7. The name is only initials (stripped is empty) → `no_hebrew_author`, and no stripped call.
8. Hebrew names resolved → the branch isn't reached, and no stripped call.
9. **All existing tests pass unedited,** including decide-nli-zero (S86), decide-hebrew-original (S85), nli-names, measure-nli-names and measure-evidence.

## Contract

In the measure / evidence section: the stripped-initials NLI-zero fallback, its conditions, "fallback only", and the validation figure (0/55 linked authors failing nameGuardOk).

# Acceptance criteria

1. As above.
2. The HARD RULE check exits 0, and all verification commands pass.
3. **Post-merge, by the planner:**
   - rerun the 300-work validation: **false "no translation" stays at exactly 6/300**; any increase → STOP;
   - measure: strict in-use expected about 7.21% → 6.82% (−2 works), strict all about −46 works;
   - full dry relink: 0 plan rows.
4. **Extra provider calls:** at most 1 memoised NLI query per guard-failing author in the no-name branch (about 51 authors all-works, 3 in-use).

# Amendment 1 (2026-12-08, operator decision after a STOP-and-report)

Attempts 4–6 correctly stopped. `tests/functions/measure-nli-names.test.ts` "only a guarded empty-record NLI answer is no_hebrew_editions" uses a fake `nliAuthor` that returns `records: 0` for **every** name. So the guard-failing names "Z. Velmor" and "Zarina Velmor Jr." now strip to a 0 → `no_hebrew_editions`, but the test expects `no_hebrew_author`.

Operator decision, quoted: "the old test pins pre-S87 behaviour, which S87 deliberately and validly supersedes (0/74). Its intent stays: a guard-failing name with a plain zero alone is NOT enough. … In that one test only, make the guarded-fail fake name-dependent: `records: 0` for the full English name, `records: 1` for the stripped name. Keep the same expected `no_hebrew_author` and the same description, and leave every other assertion untouched."

**Exact edit, and the only edit allowed in `measure-nli-names.test.ts`:**
- In that one test, the two guarded-fail assertions (authors "Z. Velmor" and "Zarina Velmor Jr.") each get their own provider set.
- Its `nliAuthor` returns `records: 0` when called with **that assertion's full English author name**, and `records: 1` for any other name (i.e. the stripped name), with `names: []`.
- Build the fake per assertion, keyed on its own full name. Don't use one shared name list: the stripped form of "Zarina Velmor Jr." equals the default WORK author, which must still get 0 in the first assertion.
- Expected classes stay `no_hebrew_author`; the description is unchanged.
- The first assertion (WORK → `no_hebrew_editions`) and the `records: 3` assertion stay byte-for-byte unchanged, as does every other test in the file.

**In the new test file:** keep the case "stripped query also 0 → `no_hebrew_editions`" (test 2).

The code change itself is unchanged; the review found it fine.
