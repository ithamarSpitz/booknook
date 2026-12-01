---
id: S58b-T1
stage: 1
model_class: hard_worker
timeout_minutes: 60
review: true
allow_protected: true
depends_on: []
allowed_paths:
  - scripts/lib/title-rules.ts
  - tests/functions/fixtures/title-rules-cases.ts
  - tests/functions/title-rules-added-works.test.ts
  - docs/contract.md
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

The S58 measure rerun found a work titled "<Question?> with <Title B> and <Title C>": an edition of three works. It agreed with an original recorded as just "<Question?>", through the S58 `?` boundary plus a tail that `tailIsPlain` accepts. A tail like that names added works, which is the omnibus shape, not a subtitle.

## HARD RULE (acceptance criterion)

No specific book may appear in code, tests or config: no real titles (English or Hebrew), no Simania or Hardcover ids, no author names, no allow-lists or deny-lists. Fixtures are invented. `python3 /home/ubuntu/operator/s55-check-diff.py` must exit 0.

**Standing rule:** If the spec conflicts with an existing test, STOP and report. Don't change rules to make a test pass.

## Change (tailIsPlain only)

Operator decision (2026-12-01), quoted: "tailIsPlain rejects a tail starting with "with", "and", "&" or "plus" followed by more title words. That's an added-works marker, the omnibus shape."

**The "and other" exemption: approved by the operator (2026-12-01): "It's consistent with S55c."** As specified, the rule fails the operator's own gate ("0 agreements lost on DB links"). One correct prod link is a work "<Title>: And Other Thoughts on <Topic>" whose NLI original is "<Title>". With the exemption, a tail whose first two words are "and other" is not an added-works marker. That is consistent with S55c's extension exemption ("and other <plural noun>": the edition contains the work). With it, the DB loses 0 and the target still flips (see Blast).

- **How to read the tail:** the tail's words as `rawWords` gives them (the leading separator dropped, `&` read as "and"), lowercased.
- **When it fires:** the first word is `with`, `and` or `plus`, and at least one more word follows.
- Only `tailIsPlain` changes. `SPLIT`, `splitMain`, the S58 `?`/`!` split, and every other rule stay as they are.

## Fixtures (invented)

From the operator:
- "<Question?> with <Two Words> and <Two Words>" vs "<Question?>" → not subtitle_only. Assert the verdict.
- "<Question?> <Plain words>" vs "<Question?>" → still subtitle_only.

Planner additions:
- "<Title>: plus <Two Words>" vs "<Title>" → not subtitle_only.
- "<Title> & <Two Words>" vs "<Title>": the omnibus split rule may already decide this. Assert whatever the current verdict is, and report it.

Exemption:
- "<Title>: And Other <Two Words>" vs "<Title>" → still subtitle_only.
- "<Title>, and Other <Plural>" vs "<Title>" → unchanged from today. Assert it.

Existing fixtures are unchanged. Any existing fixture whose verdict changes is a STOP.

## Blast check (planner, before this brief)

The rule was emulated over the current `sameOrSubtitle` (a subtitle_only agreement is lost when every matching direction's tail is an added-works tail), across three sets:

| set | pairs (work, bridged original) | subtitle_only today | lost, rule as specified | lost, with the "and other" exemption |
|---|---|---|---|---|
| prod DB links | 1421 | 39 | **1** (the "And Other Thoughts" link: a correct link) | **0** |
| the 99 | 102 | 5 | 0 | 0 |
| all 1834 unlinked works (every pair measure's existing route compared, from an instrumented cached replay) | 4255 | 11 | 1 (the motivating three-work edition) | 1 |

Files: `runs/s58b-blast/blast-db99.jsonl`, `blast-unlinked.jsonl`, `unlinked-pairs.jsonl`.

## Contract

Under **Title rules (S55)**, add the added-works tail marker to the subtitle rule, with the "and other" exemption.

# Acceptance criteria

1. The new fixtures pass, and all existing fixtures and tests pass unedited.
2. Only `tailIsPlain` changes behaviour.
3. The HARD RULE check exits 0, and all verification commands pass.
