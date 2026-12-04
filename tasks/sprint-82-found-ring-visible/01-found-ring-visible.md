---
id: S82-T1
stage: 1
model_class: worker
timeout_minutes: 40
review: true
allow_protected: true
depends_on: []
allowed_paths:
  - public/css/add-book.css
  - tests/ui/already-shelved.html
  - tests/ui/already-shelved-harness.js
context:
  - architecture.testing
environment: null
verification:
  - npm run test:web
  - npm run check:contract
  - python3 /home/ubuntu/operator/s55-check-diff.py
---

# Goal

S81 made the "already shelved" highlight start when the tile is in view and changed the ring to `box-shadow: inset 0 0 0 3px #b06f32` on `.book.found-flash` (`add-book.css` ~line 194–213). The timings pass, but **the ring is invisible.**
- **Cause:** an inset box-shadow is painted **below the element's children**, and `.book`'s child `.cover` (an opaque `<img>` or `.cover-fallback`, the full 132×198 tile) covers it completely.
- **The planner's screenshots** in `runs/s81-ui/` show no ring in any flow, including the static reduced-motion ring.
- **The harness's `ring=unclipped` metric** only reads the computed style, so it was a false positive.

Operator decision (2026-12-04), quoted: "S82 is approved with one change. Drop the elementFromPoint check: a `::after` with pointer-events:none is never returned by elementFromPoint (it hits .cover), so that check can't prove anything. Make the pixel check mandatory: a real screenshot (CDP) at highlight start and mid-highlight, sampling the 4 edge midpoints 1–2 px inside the tile, each within tolerance of the ring colour, plus a control sample at the tile centre that is NOT ring-coloured. Use a real cover image too, not just the fallback. Verify `.book{position:relative}`, keep the fade and reduced-motion behaviour, and the scope is add-book.css + the UI harness only."

## HARD RULE (acceptance criterion)

No specific book may appear in code, tests or config:
- no real titles (English or Hebrew);
- no Simania or Hardcover ids;
- no author names;
- no allow-lists or deny-lists.

Fixtures are invented. `python3 /home/ubuntu/operator/s55-check-diff.py` must exit 0.

**Standing rule:** If the spec conflicts with an existing test, STOP and report. Don't change rules to make a test pass.

No JS behaviour change: `public/js/already-shelved.js` is out of scope. No network in the harness. No new dependencies.

## Change

1. **`public/css/add-book.css`:** draw the ring on a layer **above** the cover.
   - `.book.found-flash::after { content: ""; position: absolute; inset: 0; box-shadow: inset 0 0 0 3px #b06f32; pointer-events: none; z-index: 1; }`, or an equivalent that paints above `.cover`.
   - The `::after` must cover **the cover area only** (the tile), so it must not extend over the title popover or the stars. If `.book`'s box is taller than the cover, size the `::after` to the cover, e.g. `inset: 0 0 auto 0; aspect-ratio: 2/3`, or whatever matches `.cover`.
   - **Verify `.book { position: relative }`** applies on the library shelves (it's set in `base.css` ~line 70; check it isn't inside a media query that excludes desktop). If it doesn't apply everywhere, add `.book.found-flash { position: relative; }` in add-book.css.
   - Move the fade to the `::after`: the same ~700 ms with the same keyframes (full ring, then fading to about 30% alpha at the end).
   - **Reduced motion:** a static `::after` ring, no animation.
   - Remove the now-useless `box-shadow` on `.book.found-flash` itself.
2. **The UI harness (`tests/ui/already-shelved*.{html,js}`):**
   - Add a URL param `cover=image`: each tile renders `<img class="cover" src=…>` with an **invented, inline** image (a generated data-URI SVG or PNG with a mid-tone fill that is **not** ring-coloured, e.g. a blue-grey gradient). No network. The default stays the fallback.
   - **Remove** the `ring=unclipped` computed-style metric; it proves nothing.
   - **Expose the highlighted tile's cover rect** in viewport CSS pixels when the class goes on, e.g. `data-ring-rect="x,y,w,h"` on `#timings` and in `document.title`, so an external CDP screenshot can sample it.

## Tests

- `npm run test:web` must stay green, with existing tests unedited. A CSS-only change shouldn't affect them; if one fails, STOP and report.
- **The pixel check is mandatory and done with a real browser** by the worker's UI check, if it has a browser, **and** by the planner after merge (acceptance 3):
  - CDP screenshots at highlight start and mid-highlight;
  - sample the 4 edge midpoints 1–2 px inside the cover rect: each is within tolerance (ΔRGB ≤ 40 per channel at the start, alpha-faded allowed at mid) of `#b06f32`;
  - the tile-centre control sample is **not** ring-coloured;
  - both `cover=image` and the fallback.

# Acceptance criteria

1. As above.
2. The HARD RULE check exits 0, and all verification commands pass.
3. **Post-merge, by the planner:** headless Chrome over CDP covers the 6 flows (show, stale from outside, stale on the same route, same shelf, reduced motion, reduced motion with stale from outside), **× cover=image and the fallback**.
   - Pixel samples: all 4 edges ring-coloured at highlight start and at mid-highlight; the centre isn't.
   - The S81 timings still hold: in view ≥ 0.9 at start, ≥ 700 ms on, ≤ 2 s total.
   - Screenshots go to `runs/s82-ui/`.
4. **This is an app change** (CSS only). It reaches users only when the user merges and deploys.
