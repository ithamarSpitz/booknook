---
id: S93-T1
stage: 1
model_class: worker
timeout_minutes: 40
review: true
allow_protected: false
depends_on: []
allowed_paths:
  - public/css/base.css
  - tests/web/drawer-fit.test.mjs
context:
  - architecture.frontend
  - architecture.testing
environment: null
verification:
  - npm run test:web
  - python3 /home/ubuntu/operator/s55-check-diff.py
---

# Goal

On phones, the side menu (the wood "door" drawer, `aside.door#drawer` > `.door-panel` > `nav`) is too long since S90 added the "תיקונים ושיפורים" item. The last item, "הזמנת חברים", sits below the bottom of the panel frame, and it can't be reached. This was seen on a phone of about 412×900 CSS px.

Operator request (2026-12-25), quoted: "Fix: every item must be visible or scrollable inside the frame on small phones (360x640 and up), and keep the wood-frame design."

## HARD RULE (acceptance criterion)

No specific book may appear in code, tests or config:
- no real titles;
- no ids;
- no author names;
- no allow-lists or deny-lists.

`python3 /home/ubuntu/operator/s55-check-diff.py` must exit 0.

**Standing rule:** If the spec conflicts with an existing test, STOP and report. Don't change rules to make a test pass.

Hebrew UI, RTL. Don't change `index.html`, the menu items, their order, the icons or any JS.

## Change (`public/css/base.css`, only the `.door` / `.door-panel` rules near line 174 and their media queries)

1. The panel frame (`.door-panel`, with its border and inset shadows) stays inside the door at every viewport height. Its contents must never draw outside the frame.
   - Give the flex chain `min-height:0`.
   - Make the panel's content area scroll vertically (`overflow-y:auto`, with `overscroll-behavior:contain`) when it doesn't fit. Keep the frame border fixed while the inside scrolls: for example, scroll an inner wrapper or the `nav`, not the frame.
   - No horizontal scroll.
2. On short viewports, compact the menu so that at 412×900 all items fit **without** scrolling, and at 360×640 they fit or scroll inside the frame. Use a media query on `max-height` and/or `clamp()` with `vh`/`dvh` units. You may reduce:
   - the `h2` size and margin;
   - the link padding and font size, with a floor of about 18 px font and 44 px tap height;
   - the panel and door padding.
   Use `100dvh` where height matters, with a `vh` fallback, so mobile browser bars don't cut the bottom off.
3. Keep the wood design: the same background images, border, inset shadows, door animation, hinges and handle. The `prefers-reduced-motion` block keeps working.
4. Don't touch other screens' rules. The older `.drawer` rules (line 148) stay as they are.

## Tests (`tests/web/drawer-fit.test.mjs`, `node --test`, no network, no browser)

Static checks of `public/css/base.css`:
1. A `.door-panel` rule (or a rule for its inner scroll element) has `overflow-y: auto` (or `scroll`) and `min-height: 0`.
2. A `@media` rule with `max-height`, or a `clamp(`/`dvh` sizing on `.door-panel` h2 or nav links, exists.
3. The `.door` rule still has its `background:url("../assets/design-8.svg"` and its `rotateY` transform, so the design is kept.
4. The `.door-panel nav a` font size stays ≥18 px in every rule that sets it.
5. All existing web tests pass unedited.

# Acceptance criteria

1. As above.
2. The HARD RULE check exits 0, and all verification commands pass.
3. The reviewer checks the open drawer in a browser at 360×640 and 412×900 if possible:
   - every item is visible or reachable by scrolling inside the frame;
   - no item sits below the frame's bottom border.
   Reviewers must not leave files in the worktree.
4. **Post-merge, by the planner:** local screenshots of the open drawer at 360×640 (top and scrolled to the bottom) and at 412×900.
