---
id: S65-T1
stage: 1
model_class: hard_worker
timeout_minutes: 60
review: true
allow_protected: true
depends_on: []
allowed_paths:
  - scripts/lib/title-rules.ts
  - scripts/rematch-cached.ts
  - tests/functions/title-rules-s65.test.ts
  - tests/functions/rematch-s65.test.ts
  - tests/functions/title-rules-guard.test.ts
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

Three rule changes, decided by the operator after the S63 audit and the S64 parity gate (`runs/s64-parity/report.md`). Blasts are in `runs/s65-blast/` and `runs/s65-rematch/report.md`.

Operator decisions (2026-12-02), quoted:
- "shared_prefix/shared_suffix don't fire (fall through to step 3 → unknown) when exactly ONE side's differing remainder contains a non-English letter (diacritics or non-ASCII Latin, e.g. ä, ø, é, ñ)." Not "both sides look English", which fails on short titles (S55b).
- "1. An unconfirmed dictionary pick no longer vetoes author_books. author_books runs and decides with its own title rules, author check and duplicate guard. The dictionary pick itself stays unapplied."
- "2. The author check also accepts an edition author that equals, by skeleton (the S61 fold), a Hebrew name the decision searched with (a DB name or a sound-checked NLI name). No looser sound match than that."

## HARD RULE (acceptance criterion)

No specific book may appear in code, tests or config:
- no real titles (English or Hebrew);
- no Simania or Hardcover ids;
- no author names;
- no allow-lists or deny-lists.

Fixtures are invented. `python3 /home/ubuntu/operator/s55-check-diff.py` must exit 0.

**Standing rule:** If the spec conflicts with an existing test, STOP and report. Don't change rules to make a test pass. The only exception is the existing-test change named under "Existing tests".

## Changes

### Part 0: language gate (`scripts/lib/title-rules.ts`)

- **Word lists:** in `sharedPrefixConflict` and `sharedSuffixConflict`, build a second word list per title with the **same** tokenisation as `normWords`, but **keeping** diacritics:
  - NFC instead of NFKD;
  - no `̀-ͯ` strip;
  - combining marks count as word characters;
  - lower-cased;
  - the same leading-article drop;
  - in the prefix rule only, the same apostrophe removal.
- **The gate:**
  - It applies only when both lists have the same length as the `normWords` lists.
  - Take the differing remainder: the words after the shared prefix (prefix rule) or before the shared suffix (suffix rule).
  - Test each side's remainder against `/[À-ɏḀ-ỿ]/` (non-ASCII Latin letters).
  - When **exactly one** side matches, the rule returns `false` (no block), so `titleVerdict` falls through to its next step.
- **Place:** in the prefix rule, after the existing spelling-variant exemption; in the suffix rule, after the plural check.
- **Unchanged:** every other rule and the order.
- **Required:**
  - `"<A> <B> Was Here"` vs `"<A> <B> var här"` → not shared_prefix (verdict unknown/not_english);
  - an all-ASCII `"<P> <Q> Rising"` vs `"<P> <Q> Falling"` → still shared_prefix;
  - diacritics on **both** remainders → still shared_prefix;
  - the suffix mirror of each.

### Part 1: no dictionary veto (`scripts/rematch-cached.ts`)

- **Gate:** the author_books decision block (`decideMissedTranslation` with `withBook`, about line 1860) runs today only when `!dictionaryUnconfirmed`. Remove that condition. Keep `!proposal && !anyFailed && !linkedElsewhere`.
- **The dictionary pick:** it stays unapplied. Nothing in the dictionary route changes, and an unconfirmed pick never becomes a proposal.
- **If author_books proposes:** that is the work's proposal (via `author_books`), after the same author check, the duplicate guard and `nliEnglishMismatch` as today.
- **If it doesn't:** the skip reason and its priority are unchanged (`dictionary_unconfirmed` still outranks `author_mismatch`).

### Part 2: skeleton author on the searched names (`scripts/rematch-cached.ts` only)

Operator ruling (2026-12-02), quoted: "option 2, no existing-test edits. The decision's public shape stays as S64 (names only when nliDerived). Rematch obtains the searched names itself: it wraps the `hebrewNames`/`hebrewAuthor` providers it passes into decideMissedTranslation with a per-work recorder, and uses (recorded names ∪ decision.names when nliDerived) for the skeleton check. … Measure is untouched by part 2."

- **No change to `decideMissedTranslation` or `scripts/measure-links.ts`.** Its return shape stays exactly as S64: `names` and `nliDerived` only when NLI-derived.
- **Recorder:** in rematch's author_books block, a per-work array `searched: string[]`. The `hebrewNames` provider (and `hebrewAuthor`, if passed) that rematch hands to `decideMissedTranslation` is wrapped so that every name list it returns is appended to `searched`. The returned value is unchanged.
- **Author check:** in rematch's author_books author check **only**, the candidate also passes when `authorVariants(edition.author)` has a variant `v`, and `searched ∪ (decision.nliDerived ? decision.names : [])` has a name `n`, with `sameAuthorSkeleton(v, n)` (`scripts/lib/nli-names.ts`).
  - Nothing else changes: no sound threshold change, and no change to the forward, reverse or dictionary routes' author checks.
  - `authorAgreesWithWork` itself and `link-audit` are unchanged.
- **Existing behaviour stays:** the S64 rule (NLI-derived names join knownNames) remains.

## Existing tests (named planner change, approved)

Operator (2026-12-02), quoted: "The named test change (calls === 2 → dictionary-route lookups unchanged, else >= 2): approved as written." Also: "Gate issue (part 1): accepted. Those 3 were replay-blocked only by the dictionary NLI confirmation, not judged wrong, so they're intended gains. The other 17 must stay blocked"

`tests/functions/title-rules-guard.test.ts`, the two tests `"dictionary proposal is unconfirmed when the NLI original is different"` / `"... missing"`:
- They assert `calls === 2` (NLI original lookups). With part 1, author_books runs after the unconfirmed dictionary pick and may make more lookups in that harness.
- **The only allowed edit:** replace `assertEquals(calls, 2)` with an assertion that the **dictionary** route's lookups are unchanged, if the harness can tell them apart; otherwise `calls >= 2`.
- **Kept:** the `skipped: "dictionary_unconfirmed"`, no-proposal and summary assertions.
- If either test fails on anything else, STOP and report.

## New tests (invented fixtures; stubbed deps only)

- **`title-rules-s65.test.ts`:** the part 0 cases above, plus a `titleVerdict` check that the gated case is `unknown`.
- **`rematch-s65.test.ts`:**
  - **Part 1:**
    - the dictionary pick is unconfirmed, and author_books finds an agreeing book → proposal via `author_books`; the dictionary candidate is not proposed;
    - the dictionary pick is unconfirmed, and author_books finds nothing → skipped `dictionary_unconfirmed`, as today;
    - the dictionary pick is unconfirmed, and author_books' book is already linked to another work → no proposal (duplicate guard).
  - **Part 2:**
    - an edition author equal by skeleton (plene vs defective) to a searched DB name, with sound and similarity failing → proposal;
    - the same through an NLI-derived name;
    - an edition author **not** skeleton-equal to any searched name, and failing today's check → `author_mismatch`;
    - the forward-route author check is unchanged for the same names;
    - the recorder: a DB-derived name returned by the wrapped `hebrewNames` is the one the skeleton check uses; `decideMissedTranslation`'s return value is unchanged (no `names` on a DB-derived decision).

All other existing tests pass unedited.

## Contract

- **Title-rules section:** the language gate.
- **Rematch section:**
  - author_books is no longer vetoed by an unconfirmed dictionary pick;
  - the skeleton author acceptance on the searched names;
  - the searched-name recorder (measure unchanged).

# Acceptance criteria

1. As above. Only the named test edit is made.
2. The HARD RULE check exits 0, and all verification commands pass.
3. **Post-merge, run by the planner:**
   - **Part 0:** re-blast title rules; it must equal the prototype (1 change).
   - **Parts 1+2:** a dry rematch over the same 211 ids; it must equal the prototype (+3 / +20, with the same pairs).
   - **Audit rerun:** the known-wrong author_mismatch links stay flagged.
   - **measure --all:** strict first.
