---
id: S62-T2
stage: 2
model_class: worker
timeout_minutes: 45
review: true
allow_protected: true
depends_on:
  - S62-T1
allowed_paths:
  - scripts/lib/link-audit.ts
  - scripts/link-audit.ts
  - tests/functions/link-audit-precision.test.ts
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

The first S62 audit run (`runs/s62/report.md`) flagged 115 of 1235 links. A manual check showed most are false positives, from two gaps in S62-T1's spec:

1. **The NLI heading is the raw `100 $a`.** It is in "Last, First, dates" form (e.g. "<Last>, <First>, 1966-"), so `soundAgrees` can't match it against "<First> <Last>". 77 author_mismatch, about 65 of them correct links.
   - Also, when the NLI bridge picked a **different book's** record, its heading disagrees while the Simania author is right.
   - Hebrew-original works have Hebrew `original_authors`, which the Latin sound check can't compare.
2. **`title_differ` fired when no original *agreed*.** Originals in another language get `unknown` (not_english), so correct translated works were flagged. 39 title_differ, 25 of them `unknown` only.

Offline emulations of the fix are `runs/s62/emulate-fix.ts` (77 → 6) and `runs/s62/emulate-title.ts` (39 → 14).

Operator decision (2026-12-01), quoted: "S62-T2 (small): make the tool match your emulations, so a rerun gives the true list. Normalise the heading to "First Last" (drop dates, niqqud, alternates); either Hebrew heading agreeing is enough; Hebrew original authors are compared by skeleton; title_differ only when some original says differ and none says agree."

## HARD RULE (acceptance criterion)

No specific book may appear in code, tests or config:
- no real titles (English or Hebrew);
- no Simania or Hardcover ids;
- no author names;
- no allow-lists or deny-lists.

Fixtures are invented. `python3 /home/ubuntu/operator/s55-check-diff.py` must exit 0.

**Standing rule:** If the spec conflicts with an existing test, STOP and report. Don't change rules to make a test pass.

## Change (`scripts/lib/link-audit.ts` only)

1. **`normalizeHeading(raw): string`** (exported, pure):
   - Strip niqqud and cantillation (U+0591–U+05C7).
   - Remove parenthetical parts, e.g. "(<alternate spelling>)".
   - If the text contains a comma, split on commas, trim, and drop empty parts and parts made only of digits, spaces, `?`, `.` and `-` (dates). With ≥ 2 parts left, the result is `"<part 2> <part 1>"`; with one part, that part.
   - Collapse whitespace and trim.
2. **Headings:**
   - **The NLI heading** is `normalizeHeading(nli.author)` when it contains a Hebrew letter.
   - **The Simania heading** is `normalizeHeading(edition.author)` when it contains a Hebrew letter.
   - `heading` / `heading_source` in the result keep today's order and meaning (NLI first, else Simania), but hold the **normalised** text.
3. **Author agreement.** An original author `a` (blank entries skipped) agrees with a heading `h` when either:
   - `a` contains a Hebrew letter and `sameAuthorSkeleton(h, a)`; or
   - `a` is Latin and today's three routes hold: `soundAgrees(h, a)`, the store-name skeleton, or `versoAuthor`.
4. **`author_mismatch`:** at least one Hebrew heading exists, and **no** heading (NLI or Simania) agrees with **any** original author.
   - When the Simania heading agrees but the NLI heading doesn't, add the info flag **`nli_record_author_differs`**. It isn't a suspect: the NLI bridge matched another book's record.
   - Planner addition, for the operator's read: in that case the NLI **original** also belongs to the other book, so it is left out of the title check in rule 5. Only the WD original counts. In the first run this is what flagged the travel-guide and "<other title>" cases as title_differ.
5. **`title_differ`:** at least one bridge original gets `titleVerdict(...).verdict === "differ"`, **and** none gets `agree`. Use the same `ctx` as today.
   - When the only verdicts are `unknown`, add the info flag **`title_unknown`**. It isn't a suspect.
6. **Unchanged:** `non_hebrew_edition`, `adaptation_marker`, `no_original`, `suspect` (reasons 1–4 only), the CLI, its I/O and its output fields. Only the reason values and the normalised heading change.
7. **CLI summary, the only change allowed in `scripts/link-audit.ts`.** Planner scope fix after review attempt 1, which found that the summary turns the new flags into `null`.
   - **Don't change the existing summary line.** An existing test (`link-audit.test.ts` → "CLI writes one line per link and prints reason counts") asserts that line's exact object, so adding keys to it would break that test.
   - After the existing summary line, print a **second** stdout line: `{"info":{"nli_record_author_differs":<n>,"title_unknown":<n>}}`. Both are always present, as numbers.
   - The tally loop must never count a reason it doesn't know into the existing summary; no `NaN` and no `null`.
   - Nothing else in that file changes.
   - Add a CLI test in `link-audit-precision.test.ts` where stubbed rows produce both flags. Assert the second line's counts, and that the first line equals what the existing test expects for its keys.

## Tests (new file `link-audit-precision.test.ts`; invented names and titles)

- **`normalizeHeading`:**
  - `"<Last>, <First>, 1966-"` → `"<First> <Last>"`;
  - `"<Last>, <First> <Middle>, 1899-1985"` → `"<First> <Middle> <Last>"`;
  - a pointed heading with a parenthetical alternate → unpointed, without the parenthetical;
  - a heading with no comma → unchanged apart from whitespace.
- **Inverted NLI heading:** an inverted heading of a Latin author that sounds alike → no `author_mismatch`.
- **Mis-picked NLI record:** the NLI heading is unrelated, but the Simania heading agrees → no `author_mismatch`, and `nli_record_author_differs` is set.
- **Both disagree:** both headings unrelated → `author_mismatch`.
- **Hebrew original author:** a skeleton-equal heading (plene vs defective) → agrees; a different Hebrew name → `author_mismatch`.
- **Unknown verdict:** the only original is in another language (`unknown`) → no `title_differ`, and `title_unknown` is set.
- **Mixed verdicts:** one original `differ` and one `agree` → no `title_differ`. Only `differ` → `title_differ`.

All existing tests pass unedited.

## Contract

Update the **Link audit (S62)** paragraph:
- the heading normalisation;
- either heading may agree;
- Hebrew authors are compared by skeleton;
- the stricter title_differ;
- the two info flags.

# Acceptance criteria

1. The classifier behaves as above. All existing tests pass unedited.
2. The HARD RULE check exits 0, and all verification commands pass.
3. **Post-merge gate, run by the planner:** rerun the audit into `runs/s62b/`.
   - **Wanted:** the 5 wrong links plus the 1 unclear from `runs/s62/report.md`.
   - **The 3 sound misses** still come out as `author_mismatch`. Code can't tell them apart without a list, so the report lists them as info.
   - **The title-rule over-blocks** from that report stay `title_differ` until S63 fixes the rules. The report lists them separately as "correct links, S63".
   - Any other difference is reported, not tuned away.
