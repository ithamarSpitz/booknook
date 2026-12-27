---
id: S102-T1
stage: 1
model_class: worker
timeout_minutes: 30
review: true
allow_protected: false
depends_on: []
allowed_paths:
  - supabase/functions/where-to-get/index.ts
  - tests/functions/where-to-get.test.ts
context:
  - architecture.testing
environment: null
verification:
  - npm run check:functions
  - npm run test:functions
  - python3 /home/ubuntu/operator/s55-check-diff.py
---

# Goal

In the post-merge E2E of S101, every real lookup through the local `where-to-get` came back `unknown`. The cause, measured on a real response on 2026-12-27: Primo sends `"delivery": { "holding": null }` for a record that has no physical copies (for example, a digital or reference record). `validDocs` accepts only `undefined` there, so a single such doc makes the whole response "malformed" and the lookup `unknown`. In the same response, other docs had real `available` holdings.

Operator rule, quoted: "Any error counts as unknown (hidden)." A record with no copies is not an error; it's a doc with no holdings.

## HARD RULE (acceptance criterion)

No specific book may appear in code, tests or config:
- no real titles;
- no ids;
- no author names;
- no allow-lists or deny-lists.

`python3 /home/ubuntu/operator/s55-check-diff.py` must exit 0. Use made-up titles in tests.

**Standing rule:** If the spec conflicts with an existing test, STOP and report. Don't change rules to make a test pass.

## Change (`supabase/functions/where-to-get/index.ts`, `validDocs` only)

- `delivery: null` and `delivery.holding: null` are treated as "no holdings" (the same as absent).
- Optional display fields (`title`, `creator`, `contributor`) that are `null` are treated as absent.
- Everything else stays as it is. A wrong type (for example, a holding whose `libraryCode` is a number, or `docs` not an array) is still malformed → `unknown`.

## Tests (`tests/functions/where-to-get.test.ts`, add)

1. A response with one doc whose `delivery.holding` is `null` and a second matching doc with an `available` / `השאלה` holding → `ok` with that branch.
2. A doc with `delivery: null`, or with `creator: null`, → treated as no holdings / no creator, with no error.
3. Existing tests pass unedited, including the malformed-type cases.

# Acceptance criteria

1. As above. All verification commands pass, and the HARD RULE check exits 0.
2. **Post-merge, by the planner:** a real lookup through the local function returns `ok`.
