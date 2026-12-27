---
id: S97-T1
stage: 1
model_class: worker
timeout_minutes: 30
review: true
allow_protected: false
depends_on: []
allowed_paths:
  - public/js/fix.js
  - public/css/fix.css
  - tests/web/fix-viewer-rtl.test.mjs
context:
  - architecture.frontend
  - architecture.testing
environment: null
verification:
  - npm run test:web
  - python3 /home/ubuntu/operator/s55-check-diff.py
---

# Goal

Two RTL display bugs in the S96 image viewer, found in the post-merge 390 px check (`runs/s96-shots/05-viewer-1-of-3.png`):
1. The counter `.fix-viewer-count` shows "3 / 1" for the first of three images, because bidi reorders the numbers.
2. The prev and next buttons look identical. They use the characters "›" and "‹", which mirror in RTL, so both render the same way.

Operator request (2026-12-27), quoted, for the S96 viewer: "Show them as a thumbnail row and tap to view full size." This is a follow-up so the viewer reads correctly.

## HARD RULE (acceptance criterion)

No specific book may appear in code, tests or config:
- no real titles;
- no ids;
- no author names;
- no allow-lists or deny-lists.

`python3 /home/ubuntu/operator/s55-check-diff.py` must exit 0.

**Standing rule:** If the spec conflicts with an existing test, STOP and report. Don't change rules to make a test pass.

## Change (`public/js/fix.js`, `public/css/fix.css`)

1. **Counter:** render it as `<span class="fix-viewer-count" dir="ltr">1 / 3</span>`, with the current index first, so it reads "1 / 3".
2. **Arrows:** replace the arrow characters with inline SVG chevrons (no text glyphs), so they don't depend on bidi mirroring.
   - In RTL, **"next" is on the left and points left**, and **"previous" is on the right and points right**.
   - Keep the existing `data-act` values, `aria-label`s ("הקודמת" / "הבאה") and positions.
3. Nothing else changes.

## Tests (`tests/web/fix-viewer-rtl.test.mjs`, fake ctx as in `tests/web/fix-multi.test.mjs`)

1. Open the viewer on a 3-image message. The counter element has `dir="ltr"` and text `1 / 3`. After next, it reads `2 / 3`.
2. The prev and next buttons each contain an `<svg>`, with no "‹" or "›" characters. Their `path` data differ, so the two point in opposite directions.
3. All existing tests (including `fix-multi.test.mjs`) pass unedited.

# Acceptance criteria

1. As above.
2. The HARD RULE check exits 0, and all verification commands pass.
3. **Post-merge, by the planner:** a 390 px screenshot of the open viewer.
