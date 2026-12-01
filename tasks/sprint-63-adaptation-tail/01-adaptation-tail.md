---
id: S63-T1
stage: 1
model_class: hard_worker
timeout_minutes: 60
review: true
allow_protected: true
depends_on: []
allowed_paths:
  - scripts/lib/title-rules.ts
  - tests/functions/title-rules.test.ts
  - tests/functions/title-rules-parity.test.ts
  - tests/functions/fixtures/title-rules-cases.ts
  - tests/functions/title-rules-s63.test.ts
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

The S62 link audit (`runs/s62/report.md`) found title-rule cases of two kinds:
- **Over-blocks:** correct links that the rules call `differ`. These also cost recall on new proposals.
- **One under-block:** a graphic-novel adaptation linked to the original novel's edition.

This task fixes four general classes in `scripts/lib/title-rules.ts`.

Operator decisions (2026-12-01), quoted:
- "the S55c format-tail list including "graphic novel" was my mistake. A graphic-novel adaptation is a different work, not a format of the same one. … remove "graphic novel" (and "manga"/"comic") from the R1 format-tail exemption, so "<X> Graphic Novel" vs "<X>" → extension/differ, and update that S55c test as an explicit planner change quoting this decision. … Keep "illustrated", "edition", "unabridged", "a novel" etc. as format tails."
- "take variant C as well: an adaptation marker after a subtitle separator on ONE side only (e.g. "<X>: The Graphic Novel" vs "<X>") → differ, rule adaptation."
- "(b) companion/omnibus shouldn't fire on a subtitle when the MAIN titles are equal (Natural/Oral History of…, long "and" subtitles). Return of the Shadow must stay blocked;"
- "(c) shared_prefix spelling: possessive/plural apostrophes and a 1-letter edit in names should go to the spelling-variant exemption (as R2(b));"
- "(d) the numeral rule should read digit-letter mixes ("Th1rt3en") as no number, and a series-position numeral before a subtitle colon ("<Series> III: <Title>" vs "<Title>") as a subtitle case."
- "The dissimilar original-language titles stay as they are (unknown is fine)."
- Gate: "0 agreements lost, and every known-wrong case still blocked".

## Blast (planner, `runs/s63-blast/`, read-only, cache-only)

The planner built a prototype of exactly the rules below and compared old and new `titleVerdict` on three corpora:
- all 1235 links (1406 original pairs);
- the 99 proposals (98 pairs, 27 of them `replay_blocked` known-wrong or doubtful);
- the 64 S60+S61 new missed, crossed with the 192 originals measure saw for them (12288 pairs).

| change | links | p99 | new missed |
|---|---|---|---|
| (a) + adaptation | 2 agree → differ/adaptation: the 1984 graphic-novel link, NLI and WD, **known wrong** | 0 | 0 |
| (b) | 5 differ → agree (World War Z ×2, Cooked, Omnivore's Dilemma, Looming Tower); 2 differ → unknown (Eat Pray Love, "Looming tower") | 0 | 0 |
| (c) | 4 differ → agree (Hornet's/Hornets', Adam Connor/Conor, God's Name/mane, Hugo Cabret/Cabert) | 0 | 0 |
| (d) | 1 differ → agree (Waste Lands ↔ "<Series> III: The Waste Lands"); 1 differ → unknown (Th1rt3en) | 0 | 0 |
| **all** | **2 lost (the known-wrong link only), 10 gained, all checked as the same work** | **0** | **0** |

The only agreement lost is the known-wrong link. None of the 99 changes, so every replay-blocked case stays blocked, Return of the Shadow included. The 64 new missed don't change.

With the prototype applied, the suite fails only the one named S55c assertion below. The new rule name needs the two table additions below.

## HARD RULE (acceptance criterion)

No specific book may appear in code, tests or config:
- no real titles (English or Hebrew);
- no Simania or Hardcover ids;
- no author names;
- no allow-lists or deny-lists.

The marker words (graphic novel, manga, comic) are a generic format vocabulary. Fixtures are invented. `python3 /home/ubuntu/operator/s55-check-diff.py` must exit 0.

**Standing rule:** If the spec conflicts with an existing test, STOP and report. Don't change rules to make a test pass. The only exceptions are the existing-test changes named under "Existing tests".

## Changes (`scripts/lib/title-rules.ts`)

### (a) Adaptation

1. **Format tails:** remove `"graphic novel"` from `FORMAT_TAILS`. `"manga"` and `"comic"` stay out. The other tails and their order are unchanged. Required: `"<X>"` vs `"<X> Graphic Novel"`, `"<X> Manga"` and `"<X> Comic"` → `titleBlock` = `"extension"`.
2. **New `TitleRule` value `"adaptation"`.**
   - `adaptWords(text)`: the lower-cased `rawWords` joined by spaces match `\b(graphic novel|manga|comics?)\b`.
   - `adaptationConflict(a, b)`: true when `adaptWords(splitMain(a).tail)` and not `adaptWords(b)`, or the same the other way round.
   - **In `titleBlock`:** check it **first**, before numeral, and return `"adaptation"`.
   - **In `tailIsPlain(tail, short)`:** return false when `adaptWords(tail)` and not `adaptWords(short)`. Without this, `sameOrSubtitle` would accept `"<X>: The Graphic Novel"` vs `"<X>"` as subtitle_only before the block runs.
   - Update the `titleBlock` order comment.

### (b) Companion / omnibus on an equal main, descriptor subtitles

- **Companion.** `companionConflict(a, b)` doesn't fire when, for the side `s` with the phrase and the other side `o`, all of these hold:
  - `splitMain(s)` has a tail;
  - `norm(main(s)) === norm(main(o))`, non-empty;
  - `main(s)` has no companion phrase;
  - the tail **starts with an indefinite article** (`a` / `an`, first raw word);
  - `!overlapGate(tail, main(s))`, i.e. the subtitle isn't about the main title.
- **Subtitle.** In `sameOrSubtitle`, after today's check for each `[long, short]`, also accept `"subtitle_only"` when all of these hold for `long = "<cMain>: <cTail>"` (split at the first `:`):
  - `norm(cMain) === norm(short)`;
  - `cTail` has a companion phrase, starts with `a` / `an`, and `!overlapGate(cTail, short)`;
  - `cTail` has no omnibus marker, no adaptation word and no number.
- **Omnibus.** `splitOmnibus(work, candidate)` doesn't fire when the conjunction it found lies **after** the first `SPLIT` position of the work, and `norm(mainOf(work)) === norm(mainOf(candidate))`, non-empty.
- **Planner note (why "indefinite article"):** an existing approved fixture, `title-rules-cases.ts` → `"empty remainder, companion tail"`, requires `"Hollow Crown"` vs `"Hollow Crown: The History of Iron Gate"` → `companion`. A companion volume names its subject with "The History of …". A descriptor subtitle of the work itself reads "A Natural History of …" / "An Oral History of …". The indefinite-article condition keeps that fixture, and the blast shows it still takes all four real companion over-blocks.
- **Unchanged:** a "Return of the Shadow"-shaped title has different mains, so it stays blocked. A "<X>: The Making of <X>" subtitle is about the main, so `overlapGate` keeps it blocked.

### (c) shared_prefix spelling

In `sharedPrefixConflict(a, b)`:
- Compute the words from the titles with apostrophes (`'`, `’`, `ʼ`) **removed** (not split), so "Hornet's" and "Hornets'" both become "hornets".
- After today's similarity exemption, also return false when the remainders have the same word count and each pair of words is equal, or both are ≥ 4 letters with `levenshtein ≤ 2`. This is the same exemption as `sharedSuffixConflict`'s `spellingVariant` (R2(b)); reuse one helper for both.

### (d) Numerals

- **Mixed tokens.** In `titleNumbers`, digit runs inside a token that mixes letters and digits don't count, e.g. "Th1rt3en". A pure ordinal like "21st", "2nd", "3rd" or "4th" (`^\d+(st|nd|rd|th)$`, case-insensitive) still counts. Tokens are the `[\p{L}\p{N}]+` runs.
- **`seriesPositionSubtitle(long, short)`** is true when all of these hold:
  - `long` has a `:`;
  - its part before the first `:` has ≥ 2 raw words, and the last of them is a digit run or a `ROMAN` key;
  - neither the part after the colon (trimmed) nor `short` carries a number;
  - `norm(tail) === norm(short)`.
- **Where it applies:**
  - `numeralConflict(a, b)` returns false when it holds in either direction;
  - `sameOrSubtitle` returns `"subtitle_only"` when it holds in either direction, right after the exact check.

## Existing tests (named planner changes; nothing else in these files changes)

1. **`title-rules.test.ts` → `"extension strips whole format tails repeatedly before the plural exemption"`** (the S55c test), quoting the operator's decision above:
   - move `"Graphic Novel"` and `"Graphic Novel Illustrated Edition Complete"` from the null list to the `"extension"` list;
   - add `"Illustrated Edition Complete"` to the null list.
2. **`title-rules-parity.test.ts` → `"title fixture table covers every TitleRule"`:** add `adaptation: true` to `allRules`. The new rule value requires it.
3. **`fixtures/title-rules-cases.ts`:** add one invented case, so the table covers the new rule:
   `{ name: "adaptation marker after a separator on one side", work: "<Invented>: The Graphic Novel", candidate: "<Invented>", match: false, verdict: "differ", rule: "adaptation" }`.
   Check that every parity test using the table passes with it: the guard, part 1 and the NLI mismatch.

Report all three in the final report.

## New tests (`title-rules-s63.test.ts`; invented titles)

- **(a):**
  - `"<X>"` vs `"<X> Graphic Novel"` / `"<X> Manga"` / `"<X> Comic"` → extension and differ.
  - `"<X>"` vs `"<X> Illustrated Edition"` / `"<X> A Novel"` / `"<X> Unabridged"` → null.
  - `"<X>: The Graphic Novel"` vs `"<X>"`, both ways → differ/adaptation.
  - The marker on both sides → not adaptation.
- **(b):**
  - `"<X>: A Natural History of <Y>"` vs `"<X>"` → agree/subtitle_only.
  - `"<X>: An Oral History of <Y>"` vs `"<X>"` → agree.
  - `"<X>: The History of <Y>"` vs `"<X>"` → still companion. This is the existing fixture's shape.
  - `"<X>: The Making of <X>"` vs `"<X>"` → still companion.
  - A `"<Z>: The History of <X>, Part One"` vs `"<X>"` shape (different mains) → still blocked.
  - `"<X>: <A> and the Road to <B>"` vs `"<X>"` → not omnibus.
  - `"<A> and <B>"` vs `"<A>"` (conjunction in the main) → still omnibus, exactly as today.
- **(c):**
  - possessive/plural apostrophe variants → not shared_prefix;
  - a name with one letter dropped, and a transposed 4-letter word → not shared_prefix;
  - `"<P> <Q> Rising"` vs `"<P> <Q> Falling"` → still shared_prefix.
- **(d):**
  - a mixed letter-digit token → no number;
  - `"21st"` still counts;
  - `"<Series> III: <Title>"` vs `"<Title>"`, both ways → agree/subtitle_only;
  - `"<Series> III: <Title>"` vs `"<Series> IV: <Title>"` → still numeral;
  - `"<Series> III"` vs `"<Series>"` → still numeral.

All other existing tests pass unedited.

## Contract

In the title-rules section:
- the format-tail list change;
- the new `adaptation` rule and its place in the order;
- the descriptor-subtitle exemption for companion and omnibus;
- the shared_prefix spelling exemption;
- the two numeral readings.

# Acceptance criteria

1. The behaviour is as above. Only the three named existing-test changes are made, and all other tests pass unedited.
2. The HARD RULE check exits 0, and all verification commands pass.
3. **Post-merge, run by the planner:**
   - rerun the S63 blast against the merged rules; it must equal the prototype's result above;
   - rerun the S62 audit: the title over-block suspects drop, and the 1984 link becomes `title_differ`;
   - rerun measure --all: strict first.
