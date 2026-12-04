---
id: S81-T1
stage: 1
model_class: worker
timeout_minutes: 45
review: true
allow_protected: true
depends_on: []
allowed_paths:
  - public/js/already-shelved.js
  - public/css/add-book.css
  - tests/web/already-shelved.test.mjs
  - tests/ui/already-shelved.html
  - tests/ui/already-shelved-harness.js
context:
  - contract
  - architecture.testing
environment: null
verification:
  - npm run test:web
  - npm run check:contract
  - python3 /home/ubuntu/operator/s55-check-diff.py
---

# Goal

S75 ("already shelved": show me where / move it here) is merged. The planner's headless-Chrome check (`runs/s75-ui/`, 2026-12-04) met the ≤ 2 s bar, but found two visibility problems in "show me where". The operator confirmed both from the screenshots:

1. **The highlight runs while the shelf is still scrolling.** `showBookOnShelf` adds `.found-flash` about 15 ms after the click (`already-shelved.js` ~line 166–168), right after `scrollIntoView({ behavior: "smooth" })`.
   - On a 26-book RTL row, the smooth scroll takes about 800–900 ms, and the 900 ms flash ends about when the tile arrives.
   - So the user sees the highlight for only about 100–150 ms. Reduced motion and the stale paths aren't affected.
2. **The ring is clipped:** `.book.found-flash` uses `outline: 3px solid; outline-offset: 4px` plus an outer `box-shadow` animation (`add-book.css` ~line 194–203). The row's `overflow-x: auto` clips it, so only the top and right edges show.

Operator decision (2026-12-04), quoted:
"1. The highlight starts when the tile is actually in view (scrollend, or an IntersectionObserver with ≥90% visible, with a fallback timer), and stays visible for ≥700 ms after that. Total click → highlight end ≤2 s, including the stale paths.
2. The highlight is drawn inside the tile (inset box-shadow or an inset outline), so all 4 sides are visible in the scrolled row. Keep it minimal (a thin ring, a subtle fade).
3. The UI harness asserts the tile is ≥90% in the viewport when the highlight class goes on, and that the computed ring isn't clipped (or check by screenshot). Re-measure all 6 flows, and take new screenshots at highlight start and mid-highlight.
4. Scope: already-shelved.js, add-book.css and the UI harness/tests only."

## HARD RULE (acceptance criterion)

No specific book may appear in code, tests or config:
- no real titles (English or Hebrew);
- no Simania or Hardcover ids;
- no author names;
- no allow-lists or deny-lists.

Fixtures are invented. `python3 /home/ubuntu/operator/s55-check-diff.py` must exit 0.

**Standing rule:** If the spec conflicts with an existing test, STOP and report. Don't change rules to make a test pass.

Tests never call providers or a real DB. No new runtime dependencies.

## Change

1. **`public/js/already-shelved.js`, `showBookOnShelf`:**
   - After `scrollToTile`, **wait until the tile is in view** before adding the highlight class: the tile's bounding rect is ≥ 90% inside both the row's scroll box and the viewport.
     - Use `scrollend` on the row/document and/or an `IntersectionObserver` with `threshold: 0.9`.
     - Use a **fallback timer**: if neither fires, add the highlight anyway at the latest moment that still leaves ≥ 700 ms before the 2 s deadline.
     - Where `IntersectionObserver` or `scrollend` is missing (test DOM stubs), fall back to the timer or an immediate rect check.
   - **Under reduced motion**, the scroll is instant, so the highlight starts as soon as the tile is in view, as today.
   - **The highlight stays on for ≥ 700 ms** once it starts. Remove it on `animationend` or a timer, whichever is later than 700 ms.
   - **Total click → highlight end ≤ 2 s**, including the stale reload paths. Keep `SHOW_START_MARK`, `HIGHLIGHT_START_MARK` and `HIGHLIGHT_END_MARK`, with the same names and meaning. `HIGHLIGHT_START_MARK` is now set when the class goes on, i.e. after the tile is in view.
   - **Don't change** move, dialog, the 409 handling, the reload rules or server-location-wins.
2. **`public/css/add-book.css`, `.book.found-flash`:** draw the ring **inside** the tile so it can't be clipped by the row's overflow.
   - Use an inset `box-shadow` (e.g. `inset 0 0 0 3px #b06f32`), or `outline-offset` ≤ −3px. Remove the outer `outline-offset: 4px` and the outer box-shadow.
   - A subtle fade is allowed, e.g. the ring's opacity or colour easing out over the last ~300 ms. The duration must match the ≥ 700 ms visible time.
   - **Reduced motion:** a static inset ring, no animation, removed by the timer.

## Tests

**`tests/web/already-shelved.test.mjs`** (DOM stubs; new tests, existing ones unedited unless they assert the old timing, in which case STOP and report):
- The highlight class is **not** added before the tile reports ≥ 90% in view. With a stub IntersectionObserver or a stub rect sequence, it is added once that happens.
- If in-view never reports, the fallback timer adds the class with ≥ 700 ms left before the 2 s deadline.
- The class stays ≥ 700 ms (fake timers), and the total stays ≤ 2 s.
- Reduced motion → the class is added at once (the tile is in view after the instant scroll).

**UI harness (`tests/ui/already-shelved*.{html,js}`):**
- When the class goes on, record the tile's visible fraction (intersection of its rect with the row's and the viewport's rects) into `#timings` / `document.title`, e.g. `visible=0.97`.
- Record whether the ring is unclipped: the computed `box-shadow` is inset, or `outline-offset` ≤ 0.

## Contract

Docs only if the contract describes the highlight. Otherwise no change.

# Acceptance criteria

1. As above.
2. The HARD RULE check exits 0, and all verification commands pass.
3. **Post-merge, by the planner:** headless Chrome on the harness re-measures all 6 flows: show, stale from outside, stale on the same route, same shelf, reduced motion, and reduced motion with stale from outside.
   - Each must show: visible ≥ 0.9 when the highlight starts; highlight on ≥ 700 ms; total ≤ 2 s.
   - Screenshots at highlight start and mid-highlight go into `runs/s81-ui/`, with all 4 sides of the ring visible.
4. **This is an app change** (client only). It reaches users only when the user merges and deploys.
