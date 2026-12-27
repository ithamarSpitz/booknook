---
id: S98-T3
stage: 3
model_class: worker
timeout_minutes: 45
review: true
allow_protected: false
depends_on:
  - S98-T2
allowed_paths:
  - public/js/fix.js
  - public/css/fix.css
  - tests/web/fix-scroll.test.mjs
context:
  - architecture.frontend
  - architecture.testing
environment: null
verification:
  - npm run test:web
  - python3 /home/ubuntu/operator/s55-check-diff.py
---

# Goal

A fix-report thread must always show its latest message.

Operator request (2026-12-27, from the user), quoted: "a fix-report thread must open scrolled to the bottom, so the latest message is visible right away. On a new message, scroll to it if the user is near the bottom; otherwise show a small 'new message ↓' chip. Also after images load (no jump back up)."

## HARD RULE (acceptance criterion)

No specific book may appear in code, tests or config:
- no real titles;
- no ids;
- no author names;
- no allow-lists or deny-lists.

`python3 /home/ubuntu/operator/s55-check-diff.py` must exit 0.

**Standing rule:** If the spec conflicts with an existing test, STOP and report. Don't change rules to make a test pass.

Hebrew UI, RTL. Build on S98-T2's `refresh()` hook in `fix.js`; don't change its contract.

## Change (`public/js/fix.js`, `public/css/fix.css`)

1. Export the pure helper `isNearBottom({ scrollTop, clientHeight, scrollHeight }, slack = 120)` → boolean. Use it against the scroller that actually scrolls the thread (the window/document on this screen, or the thread element if it scrolls itself).
2. **Opening a chat:** after `renderChat()`, scroll so the last message is fully visible, above the composer. Images in the thread can finish loading later and push content down. For each `img` that isn't `complete` yet, re-pin to the bottom on its `load`/`error`, but only while the reader hasn't scrolled away (track the reader's scrolls: stop pinning once `isNearBottom` turns false because of a user scroll). No jump back up.
3. **New messages** (from `refresh()`, or after the reader sends one):
   - if the reader was near the bottom before the update, or the new message is their own: scroll to it (smooth unless `prefers-reduced-motion`);
   - otherwise show a small chip, `button.fix-new-chip` "הודעה חדשה ↓", fixed just above the composer, centred, using the existing tokens. Clicking it scrolls to the bottom and hides it. It also hides itself once the reader reaches the bottom.
4. Leaving the chat (back to the list, or unmount) removes the scroll and image listeners and the chip.

## Tests (`tests/web/fix-scroll.test.mjs`, `node --test`, fake DOM as in `tests/web/fix.test.mjs`)

1. `isNearBottom`: at the bottom → true, 119 px away → true, 300 px away → false.
2. Opening a chat calls the scroll-to-bottom path. A later image `load` re-pins while near the bottom, and doesn't once the reader has scrolled up.
3. `refresh()` with a new operator message:
   - when near the bottom: scrolls, no chip;
   - when scrolled up: the chip is shown and there's no scroll; clicking the chip scrolls and hides it.
4. Sending one's own message always scrolls.
5. All existing tests (including the S98-T2 fix-live tests) pass unedited.

# Acceptance criteria

1. As above.
2. The HARD RULE check exits 0, and all verification commands pass.
3. **Post-merge, by the planner:** 390 px screenshots of a long thread with images opening at the bottom, of the chip when scrolled up, and of the auto-scroll when at the bottom.
