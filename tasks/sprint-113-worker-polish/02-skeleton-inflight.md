---
id: S113-T2
stage: 1
model_class: worker
timeout_minutes: 30
review: true
allow_protected: false
depends_on: []
allowed_paths:
  - public/js/where-to-get.js
  - tests/web/where-to-get.test.mjs
context:
  - architecture.frontend
  - architecture.testing
environment: null
verification:
  - npm run test:web
  - python3 /home/ubuntu/operator/s55-check-diff.py
---

# Goal

Fix report b28151b8, S112 follow-up. The planner's real E2E found a flicker in `render()` in `public/js/where-to-get.js`. When one source has answered with places in range and another source has not answered yet, the list shows the places with **no** skeleton for the unanswered source. Today the skeleton count only covers sources already marked `pending`, so the in-flight source gets none. A skeleton appears once that source answers `pending`. So the list briefly looks complete, then a skeleton pops in.

Operator decision, quoted:

> Card never blocks; other sources render.

## HARD RULE (acceptance criterion)

No specific book may appear in code, tests or config:
- no real titles;
- no ids;
- no author names;
- no allow-lists or deny-lists.

`python3 /home/ubuntu/operator/s55-check-diff.py` must exit 0. Use made-up titles in tests.

If a test outside `allowed_paths` fails, STOP and report.

**Standing rule:** If the spec conflicts with an existing test, STOP and report. Don't change rules to make a test pass. Tests never call the network.

## Change

In `render()`, when places in range are rendered, append one skeleton for every state that is **not settled**: in flight, or pending. Today it's only `state.pending && !state.settled`. Change nothing else.

## Tests (add, `tests/web/where-to-get.test.mjs`)

1. Source A answers `ok` with a place in range. Source B's call is still unresolved (a deferred promise). The list shows A's place **and** one `.where-skeleton`.
2. B then answers `ok` with `[]`: the skeleton is gone, A's place stays, and there's no empty text.

# Acceptance criteria

1. As above. All verification passes, and the HARD RULE check exits 0.
