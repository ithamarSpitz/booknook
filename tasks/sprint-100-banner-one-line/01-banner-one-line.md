---
id: S100-T1
stage: 1
model_class: worker
timeout_minutes: 25
review: true
allow_protected: false
depends_on: []
allowed_paths:
  - public/css/base.css
  - tests/web/update-banner.test.mjs
context:
  - architecture.frontend
  - architecture.testing
environment: null
verification:
  - npm run test:web
  - python3 /home/ubuntu/operator/s55-check-diff.py
---

# Goal

In the S98 end-to-end screenshots, the new-version banner's text ("יש גרסה חדשה") wraps onto two lines at 390 px.

Operator request (2026-12-27), quoted: "the update banner text wraps at 390 px, so make it one line."

## HARD RULE (acceptance criterion)

No specific book may appear in code, tests or config:
- no real titles;
- no ids;
- no author names;
- no allow-lists or deny-lists.

`python3 /home/ubuntu/operator/s55-check-diff.py` must exit 0.

**Standing rule:** If the spec conflicts with an existing test, STOP and report. Don't change rules to make a test pass.

## Change (`public/css/base.css` only, `.update-banner` rules)

- The banner's text span never wraps: `white-space: nowrap`.
- The banner sizes to its content (`width: max-content`, still capped by the existing `max-width: 92vw`).
- The buttons don't shrink (`flex: none`).
- It still fits on one line at 320 px width.
- Change nothing else and no other selectors.

## Tests (`tests/web/update-banner.test.mjs`, static read of `base.css`)

1. A `.update-banner` rule for its span sets `white-space: nowrap`.
2. The banner's buttons have `flex: none` (or `flex-shrink: 0`).
3. All existing tests pass unedited.

# Acceptance criteria

1. As above.
2. The HARD RULE check exits 0, and all verification commands pass.
3. **Post-merge, by the planner:** banner screenshots at 390 and 320 px showing one line.
