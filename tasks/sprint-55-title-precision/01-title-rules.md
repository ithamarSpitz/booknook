---
id: S55-T1
stage: 1
model_class: hard_worker
timeout_minutes: 60
review: true
allow_protected: true
depends_on: []
allowed_paths:
  - scripts/lib/title-rules.ts
  - tests/functions/fixtures/title-rules-cases.ts
  - tests/functions/title-rules.test.ts
  - docs/contract.md
  - tests/functions/measure-evidence.test.ts
  - tests/functions/rematch-batch-originals.test.ts
  - tests/functions/rematch-evidence.test.ts
  - tests/functions/rematch-failure-detail.test.ts
  - tests/functions/rematch-recheck.test.ts
context:
  - contract
  - architecture.matching
  - architecture.testing
environment: null
verification:
  - npm run check:functions
  - npm run test:functions
  - npm run check:contract
  - python3 /home/ubuntu/operator/s55-check-diff.py
---

# Goal

Add one pure, deterministic module, `scripts/lib/title-rules.ts`, that decides whether an English work title and a candidate original title name the same single work. Add a shared fixture table that later tasks run through every call site.

This task creates the module, the fixtures and the contract section only. Do not change any caller: `scripts/lib/rematch.ts`, `scripts/measure-links.ts`, `scripts/lib/nli-english-mismatch.ts` and `scripts/rematch-cached.ts` belong to S55-T2 and S55-T3. No network, no DB, no new dependencies. Reuse `similarity` and `normalize` from `supabase/functions/_shared/utils.ts`; import them, do not edit that file.

## Why

The S54 dry runs proposed wrong links that the current fuzzy title score (Dice ≥ 0.72 in `titleMatches`, ≥ 0.6 in `decideMissedTranslation`) and the NLI agreement guard both let through:
- a numbered work linked to the next number;
- a box-set title linked to one of its books;
- a short story linked to a sibling story through shared boilerplate ("The Adventure of the …");
- a companion "history of X, Part One" linked to X.

The guard also flagged correct translations as DIFFER: originals not in English, and subtitle-only differences.

## HARD RULE (acceptance criterion)

No specific book may appear in code, tests, fixtures or config: no real titles (English or Hebrew), no Simania or Hardcover ids, no author names, no allow-lists or deny-lists. Every rule is a general class.

Fixtures use invented titles, authors and ids of the same shape, for example "Queen Mara IV" vs "Queen Mara V", or "The Riddle of the Grey Lamp" vs "The Riddle of the Silver Key". Never use a real book, not even a famous one as a class example.

`python3 /home/ubuntu/operator/s55-check-diff.py` must exit 0. Treat a FAIL line as blocking.

## API (exact names)

```ts
export type TitleVerdict = "agree" | "differ" | "unknown";
export type TitleRule =
  | "exact" | "subtitle_only"           // agree, decision step 1
  | "numeral" | "omnibus" | "companion" | "shared_prefix" // differ, step 2
  | "not_english"                        // unknown, step 3
  | "similar" | "dissimilar";            // step 4
export interface TitleContext {
  /** original_title of OTHER works by the same author, as known to the caller (may be empty). */
  siblingTitles?: string[];
}
export function titleNumbers(title: string): number[];        // sorted, unique
export function looksEnglish(title: string): boolean;
export function titleBlock(workTitle: string, candidate: string, ctx?: TitleContext): TitleRule | null; // a step-2 rule or null
export function sameOrSubtitle(workTitle: string, candidate: string): "exact" | "subtitle_only" | null;
export function titleVerdict(workTitle: string, candidate: string, ctx?: TitleContext): { verdict: TitleVerdict; rule: TitleRule; score: number };
```

## Rules

Normalisation for comparing: NFKD, drop marks, lowercase, `&` → `and`, punctuation → space, collapse spaces, drop one leading article (the/a/an).

1. **Numbers (`numeral`).** `titleNumbers` collects:
   - arabic digit runs;
   - roman numeral tokens of two or more letters (II … XX), plus single `V` and `X` when the token right before them is a word;
   - a single `I` never counts, because of the pronoun;
   - English number words one–twelve and ordinals first–twelfth, but only next to a marker word (part, book, volume, vol, no, number, chapter, season, episode, tome), in either order ("Part One", "Book Two", "Volume 3", "Second Book");
   - Hebrew ordinal words 1–12, masculine and feminine, with or without a leading ה (ראשון/הראשון/ראשונה … רביעי/הרביעי … חמישי/החמישי … שנים עשר), anywhere in a Hebrew title;
   - Hebrew letter numerals with geresh or gershayim (א׳ … י״ב, ASCII `'` and `"` accepted), only after חלק / ספר / כרך or as the last token.

   Rules:
   - Two titles in the same script must carry the same number set. One side with numbers and the other without is a conflict.
   - Across scripts (Latin vs Hebrew), it is a conflict only when both sides carry numbers and the sets differ.
2. **Omnibus (`omnibus`).** The work title is an omnibus when:
   - it contains a marker: box set, boxed set, omnibus, trilogy, collection, complete series, or "books/volumes N-M" (any dash); or
   - it splits on ` and ` / ` & ` / ` + ` into two or more parts, each of which matches some title in `ctx.siblingTitles` (similarity ≥ 0.72 after normalisation).

   Without sibling titles, "X and Y" is never an omnibus, so single works shaped "X and Y" stay matchable. An omnibus never matches a candidate unless the candidate is itself the same omnibus (`exact`).
3. **Companion (`companion`).** If either title contains, in its main part or after a ": " split, "history of", "companion to", "guide to", "making of", "art of", "notes on", "world of" or "behind the", while the other title does not contain the same phrase, they never match.
4. **Shared prefix (`shared_prefix`).** Take the longest common leading word sequence after normalisation. If it is at least 2 words and both remainders are non-empty, the remainders must have similarity ≥ 0.6. Otherwise the titles differ. This is how sibling stories ("The Riddle of the Grey Lamp" vs "The Riddle of the Silver Key") and siblings in a series are told apart.
5. **Exact or subtitle-only (`exact` / `subtitle_only`).**
   - `exact`: the normalised titles are equal.
   - `subtitle_only`: one title equals the other's main part, i.e. the text before the first `:`, `,`, ` - `, ` – ` or `(`. The dropped tail must carry no number (rule 1), no companion phrase (rule 3) and no omnibus marker (rule 2). Otherwise it is not subtitle-only, and `titleBlock` decides.
6. **Language (`not_english`).** `looksEnglish` is false for non-Latin script, and for Latin text that contains none of these function words: of, the, and, to, in, on, with, for, a, an, is, my, your, his, her, from, at, by.
7. **`titleVerdict` order. The first step that fires wins:**
   1. `sameOrSubtitle` → agree.
   2. `titleBlock` → differ.
   3. `!looksEnglish(candidate)` → unknown. So a single English word that did not match in step 1 is also unknown. This is a deliberate choice, and a test documents it.
   4. Score = max(similarity(raw), similarity(main parts)). Agree if score ≥ 0.6, or if every significant work word (length > 2, not "the"/"and") appears in the candidate. Otherwise differ.

   Return the score that was computed: 1 for exact, and 0 for a block or unknown before scoring.
8. `titleBlock` checks, in order: numeral, omnibus, companion, shared_prefix.
   - `sameOrSubtitle` never overrides a block for a numeral or companion difference, because rule 5 already excludes those tails. The same goes for an omnibus marker. For example, "X: The Complete Trilogy" vs "X" is not subtitle-only, and `titleBlock` returns `omnibus`.
   - Callers in Part 1 use: blocked → no match; else `sameOrSubtitle` → match; else their own threshold.

## Fixture table

`tests/functions/fixtures/title-rules-cases.ts` exports `TITLE_CASES: { name: string; work: string; candidate: string; siblings?: string[]; candidateScript?: "en" | "he"; match: boolean; verdict: TitleVerdict; rule: TitleRule }[]`.
- `match`: whether an author_books / reverse title match is allowed (Part 1 callers).
- `verdict` and `rule`: the NLI guard result (Part 2), computed WITHOUT siblings (the guard has none). `match` uses `siblings`.
- All entries are invented and cover every class below. `titleMatches` uses 0.72 and `decideMissedTranslation` uses 0.6, so choose every fixture whose result reaches the similarity step with a score outside [0.6, 0.72). Then both call sites must give the same `match`.

Required classes:
- Roman numeral mismatch (rejected, differ, numeral) and match (accepted).
- English number word mismatch ("…, Part One" vs a candidate without a number: rejected), and "Book Two" vs "Book 2" (accepted).
- Hebrew ordinal across scripts: an invented "King Sorel IV" against a Hebrew title with הרביעי is not blocked by the numeral rule, and against החמישי it is blocked. Test this through `titleBlock`.
- Gershayim letter numeral after חלק is read as its number.
- Omnibus by marker (rejected), and omnibus by "X & Y" with both parts in siblings (rejected).
- Complement: a single work "X and Y" with no siblings, or with only one part a sibling, is accepted.
- Companion "Y: The History of X, Part One" vs "X" (rejected), "The Art of X" vs "X" (rejected), plain "X" vs "X" (accepted).
- Sibling stories sharing "The Riddle of the …" (rejected), and the same story (accepted).
- Shared prefix with an empty remainder on one side (base title vs "Base: Part Name"): not a `shared_prefix` block. A numeral or companion tail is caught by those rules, and a plain subtitle is `subtitle_only`.
- Subtitle-only "X, Prince of Y" vs "X" (accepted, agree, subtitle_only). Article-only "The X" vs "X" (accepted, exact).
- Non-English originals (invented Latin-script titles in, e.g., Spanish-, German-, Italian- and Norwegian-like words without English function words) → verdict unknown (not_english).
- A single English word original, not exact, not a prefix or subtitle of a different work title → unknown (not_english), documented as deliberate. The same single word exact → agree (exact).
- Multi-word English candidate below 0.6 → differ (dissimilar), and at or above 0.6 → agree (similar).

## Remove real books from existing S54 tests (hard-rule fix)

The check runs on the whole branch diff against `main` (S54 + S55). It currently fails on real titles and ids in five merged S54 test files:
- `measure-evidence.test.ts`
- `rematch-batch-originals.test.ts`
- `rematch-evidence.test.ts`
- `rematch-failure-detail.test.ts`
- `rematch-recheck.test.ts`

Run `python3 /home/ubuntu/operator/s55-check-diff.py` to see the exact lines. In those files, replace every flagged real title (English and its Hebrew counterpart), id and author name with invented values of the same shape: same word count and script, the same structure (e.g. "X and Y", a series title, a Hebrew series-plus-subtitle form), and an id of the same magnitude. Keep every test's meaning and assertions otherwise unchanged; change values consistently within each test. Change nothing else in these files.

## Contract

In `docs/contract.md`, add a section **Title rules (S55)** right after the last S54 section. It states:
- the API above and the decision order;
- that `titleMatches`, `decideMissedTranslation`, `decideWrongLink` and `nliEnglishMismatch` all use it (wired in S55-T2/T3);
- the new skip reason `dictionary_unconfirmed` from S55-T3: a dictionary-only proposal is kept only when the NLI original of the edition is `exact` or `subtitle_only` against the work title. Otherwise the work is skipped with that reason, which is final (not a timing class) and is never counted as a fix;
- that no specific book may appear in code, tests, config or the DB.

Do not cite real titles in the contract section; describe classes.

# Acceptance criteria

1. The five S54 test files above contain no real book and keep their meaning; all their tests pass.
2. `tests/functions/title-rules.test.ts` runs every `TITLE_CASES` entry through `titleVerdict` without siblings (verdict and rule) and through the Part 1 rule (`titleBlock` → `sameOrSubtitle` → similarity ≥ 0.72 gives `match`), plus direct unit tests for `titleNumbers` and `looksEnglish`.
3. The HARD RULE holds and `s55-check-diff.py` exits 0 on the whole branch diff against main.
4. The functions are pure and deterministic, with no I/O.
5. All verification commands pass.
