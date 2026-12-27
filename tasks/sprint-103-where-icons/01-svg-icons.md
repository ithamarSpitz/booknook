---
id: S103-T1
stage: 1
model_class: worker
timeout_minutes: 35
review: true
allow_protected: false
depends_on: []
allowed_paths:
  - public/js/where-to-get.js
  - public/css/where-to-get.css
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

The S101 E2E screenshots at 390 px show the call and website icons in the nearby-place cards as empty boxes, because they're emoji characters (📞 🌐) and the font may not have them. The approved mockup (v6) uses inline SVG line icons. The loading skeleton also shows one long pill where the mockup has three round icon placeholders.

Approved spec (reporter, b28151b8), quoted: "three round icon buttons, vertically centered: call (tel:), website, navigation (opens maps)"; "skeleton while loading".

## HARD RULE (acceptance criterion)

No specific book may appear in code, tests or config:
- no real titles;
- no ids;
- no author names;
- no allow-lists or deny-lists.

`python3 /home/ubuntu/operator/s55-check-diff.py` must exit 0.

**Standing rule:** If the spec conflicts with an existing test, STOP and report. Don't change rules to make a test pass.

## Change

1. `iconLink` renders an inline SVG instead of text. Build it with `document.createElementNS("http://www.w3.org/2000/svg", …)`, using `viewBox="0 0 24 24"`, `aria-hidden="true"`, `fill="none"`, `stroke="currentColor"`, `stroke-width="2"`, `stroke-linecap="round"` and `stroke-linejoin="round"`. Keep the `aria-label` on the link. The exact paths, from the approved mockup:
   - call: `<path d="M6.6 3.5h3l1.6 4.2-2 1.3a10.5 10.5 0 0 0 5.8 5.8l1.3-2 4.2 1.6v3a1.6 1.6 0 0 1-1.7 1.6A15.6 15.6 0 0 1 5 5.2a1.6 1.6 0 0 1 1.6-1.7z"/>`
   - website: `<circle cx="12" cy="12" r="8.5"/>` + `<path d="M3.5 12h17M12 3.5c2.6 2.8 2.6 14.2 0 17M12 3.5c-2.6 2.8-2.6 14.2 0 17"/>`
   - navigate: `<path d="M4 11.5 20 4l-7.5 16-1.8-6.7z"/>`
2. CSS: `.where-icon svg { display:block; width:15px; height:15px }`. The link stays a 32 px circle with its content centered (flex, `align-items` and `justify-content: center`).
3. Skeleton: `.where-sk-icons` contains three `span.where-sk-icon` circles (32 px, `border-radius: 50%`, the same shimmer) in a row with a 6 px gap, at the end of line 2, vertically centered. That's the same 2-line shape as a real card: the name bar on line 1; the address bar plus the three circles on line 2.
4. No other behavior or layout change.

## Tests (`tests/web/where-to-get.test.mjs`, add)

1. A place card's three icon links each contain an `svg` element and no text content. Their `aria-label`s are `חיוג`, `אתר` and `ניווט`.
2. A skeleton card has exactly 3 `.where-sk-icon` children inside `.where-sk-icons`.
3. Existing tests pass unedited. If an existing test asserts the emoji text, STOP and report.

# Acceptance criteria

1. As above. All verification commands pass, and the HARD RULE check exits 0.
2. **Post-merge, by the planner:** E2E screenshots at 390 px showing the SVG icons and the 3-circle skeleton.
