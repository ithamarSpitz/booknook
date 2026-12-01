---
id: S63-T1
stage: 1
model_class: worker
timeout_minutes: 45
review: true
allow_protected: true
depends_on: []
allowed_paths:
  - scripts/lib/title-rules.ts
  - tests/functions/title-rules.test.ts
  - tests/functions/title-rules-adaptation.test.ts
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

`scripts/lib/title-rules.ts` → `extensionConflict` strips "format tails" before it decides whether a longer candidate is a different work. S55c put **"graphic novel"** in that list, so `"<X>"` vs `"<X> Graphic Novel"` counts as the same work. A graphic-novel adaptation is a different work.

Operator decision (2026-12-01), quoted: "the S55c format-tail list including "graphic novel" was my mistake. A graphic-novel adaptation is a different work, not a format of the same one. After S62, stage a small rule fix for my read: remove "graphic novel" (and "manga"/"comic") from the R1 format-tail exemption, so "<X> Graphic Novel" vs "<X>" → extension/differ, and update that S55c test as an explicit planner change quoting this decision. Blast first over links, the 99 and the new missed. Keep "illustrated", "edition", "unabridged", "a novel" etc. as format tails."

## Blast (`runs/s63-blast/report.md`, read-only, cache-only)

- **Corpora:**
  - all 1235 current links;
  - the 99 proposals;
  - the 64 S60+S61 new missed, crossed with the 192 bridge originals measure saw for them.
- **This change: 0 effects in all three corpora.** Only the unit test changes.

## HARD RULE (acceptance criterion)

No specific book may appear in code, tests or config:
- no real titles (English or Hebrew);
- no Simania or Hardcover ids;
- no author names;
- no allow-lists or deny-lists.

Fixtures are invented. `python3 /home/ubuntu/operator/s55-check-diff.py` must exit 0.

**Standing rule:** If the spec conflicts with an existing test, STOP and report. Don't change rules to make a test pass. The only exception is the one existing assertion this brief names below.

## Change (title-rules.ts only)

1. **`FORMAT_TAILS`:** remove `"graphic novel"`. `"manga"` and `"comic"` are not in the list today; make sure they stay out.
   - Keep `"a novel"`, `"novel"`, `"illustrated"`, `"edition"`, `"unabridged"` and `"complete"` exactly as they are, in the same order.
   - **The resulting behaviour, which is required:** `"<X>"` vs `"<X> Graphic Novel"` → `titleBlock` returns `"extension"`. The tail strips to `["graphic"]` after `"novel"` comes off, and that is a real extra word. `"<X> Manga"` and `"<X> Comic"` → `"extension"`.
2. **Nothing else changes:**
   - the direction of `extensionConflict` (the work is the prefix);
   - the separator check;
   - the "and other <plural>" exemption;
   - `sameOrSubtitle` and every other rule.

## The one existing assertion this brief changes (planner change, quoting the decision above)

In `tests/functions/title-rules.test.ts` → `"extension strips whole format tails repeatedly before the plural exemption"`:
- **Move out of the first (null) list:** `"Graphic Novel"` and `"Graphic Novel Illustrated Edition Complete"`.
- **Add them to the second (`"extension"`) list.**
- **Add to the first list:** `"Illustrated Edition Complete"`, so the repeated stripping of the kept tails stays covered.
- Every other line of that file stays unchanged.
- Report the change in the final report, quoting the decision.

## New tests (`title-rules-adaptation.test.ts`; invented titles)

- `"<X>"` vs `"<X> Graphic Novel"`, `"<X> Manga"` and `"<X> Comic"` → `"extension"`, and `titleVerdict(...).verdict === "differ"`.
- `"<X>"` vs `"<X> Illustrated Edition"`, `"<X> A Novel"` and `"<X> Unabridged"` → `null` (still the same work).
- `"<X>"` vs `"<X>: The Graphic Novel"` (separator form) → unchanged from today. This is out of scope; see the note below.

## Contract

In the title-rules section, the format-tail list no longer includes graphic novel, manga or comic: an adaptation is a different work.

# Note for the operator (not part of this task)

The blast shows the real adaptation cases go the **other way**: the work is the adaptation, and the candidate is the original novel's edition.
- **Variant B:** work `"<X> Graphic Novel"` vs `"<X>"`. In the 99 there is 1 case, already `unknown`.
- **Variant C:** the separator form `"<X>: The Graphic Novel"` vs `"<X>"`. This catches the one known wrong link (the 1984 graphic novel, from both NLI and WD) and nothing else in links, the 99 or the new missed.

Neither is in this task. Adding B or C would be a separate decision.

# Acceptance criteria

1. The behaviour is as above. Only the named assertion in `title-rules.test.ts` changes, and all other tests pass unedited.
2. The HARD RULE check exits 0, and all verification commands pass.
