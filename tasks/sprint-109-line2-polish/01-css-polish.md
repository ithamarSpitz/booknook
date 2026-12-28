---
id: S109-T1
stage: 1
model_class: worker
timeout_minutes: 20
review: true
allow_protected: false
depends_on: []
allowed_paths:
  - public/css/where-to-get.css
  - public/css/settings.css
context:
  - architecture.frontend
environment: null
verification:
  - npm run test:web
  - python3 /home/ubuntu/operator/s55-check-diff.py
---

# Goal

Fix report b28151b8, from the planner's real E2E screenshots at 390 px (2026-12-28). Two CSS-only polish fixes:

1. **Line 2 renders "תל אביב·83.8 ק״מ" with no spaces around the dot.** `.where-place-line small` is a flex container, so the whitespace in the `" · "` text node between `.where-address` and `.where-distance` is trimmed. Add `gap: 0.3em;` to `.where-place-line small`. Don't change the JS or the text nodes; the `small`'s `textContent` stays `"<address> · <distance>"`.
2. **The radius slider uses the browser's default blue.** Add `accent-color: var(--ink);` to `.settings-radius-range`, so the slider matches the app's buttons.

## HARD RULE (acceptance criterion)

No specific book may appear in code, tests or config:
- no real titles;
- no ids;
- no author names;
- no allow-lists or deny-lists.

`python3 /home/ubuntu/operator/s55-check-diff.py` must exit 0.

**Standing rule:** If the spec conflicts with an existing test, STOP and report. Don't change rules to make a test pass.

# Acceptance criteria

1. Only these two declarations are added. `npm run test:web` passes, and the HARD RULE check exits 0.
2. **Post-merge, by the planner:** real E2E screenshots at 390 px show "address · distance" with spaces, and a brown slider.
