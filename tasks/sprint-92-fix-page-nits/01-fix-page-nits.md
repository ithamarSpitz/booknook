---
id: S92-T1
stage: 1
model_class: worker
timeout_minutes: 40
review: true
allow_protected: false
depends_on: []
allowed_paths:
  - public/js/fix.js
  - public/css/fix.css
  - tests/web/fix-nits.test.mjs
context:
  - architecture.frontend
  - architecture.testing
environment: null
verification:
  - npm run test:web
  - python3 /home/ubuntu/operator/s55-check-diff.py
---

# Goal

Fix two UI nits found in the S90 fix-page end-to-end run (screenshots in `runs/s90-e2e/`, 02, 07 and 08).

Operator request (2026-12-25), quoted: "Fix both nits as a small sprint: (1) a Hebrew styled file button with the chosen file name, in place of the browser's 'Choose File'; (2) the floating menu button must not cover chat bubbles (padding or reposition)."

## HARD RULE (acceptance criterion)

No specific book may appear in code, tests or config:
- no real titles;
- no ids;
- no author names;
- no allow-lists or deny-lists.

`python3 /home/ubuntu/operator/s55-check-diff.py` must exit 0.

**Standing rule:** If the spec conflicts with an existing test, STOP and report. Don't change rules to make a test pass.

Hebrew UI, RTL. Change only the fix page: `base.css` and other screens stay untouched.

## Change

1. **File picker** (both places that use `IMAGE_INPUT`: the new-report form and the chat composer):
   - Keep the real `<input type="file" name="file" accept="image/png,image/jpeg,image/webp">`. It stays in the DOM, still reachable by keyboard and screen readers, but visually hidden with the standard visually-hidden technique. **Not** `display:none`.
   - Wrap it in a `<label class="fix-file">` that shows a styled button **"בחירת תמונה"** and a name span:
     - "לא נבחרה תמונה" by default;
     - the chosen file's name after a change;
     - plus a small **"הסרה"** button that clears the input (`value = ""`) and resets the text.
   - Export a pure helper `fileLabel(file)`: `null`/`undefined` → `"לא נבחרה תמונה"`, a file → its name, truncated in the middle to ≤32 characters with "…".
   - Existing submit and send logic must still read `input.files[0]` exactly as now.
   - Style in `fix.css` with the existing tokens, matching `.fix-secondary`. Visible focus ring.
2. **Floating menu button:**
   - On the fix screen, `#page-menu` (`.page-burger`, fixed at top:14px and right:14px, about 48×48 px) must never sit over chat content.
   - Do it inside `fix.css`, scoped to `#screen-fix`. For example, a sticky header row (back link and title) at `top:0` with an opaque background, at least 72 px tall, padded so its text clears the button, and with a `z-index` below the button's. Messages then scroll underneath the header, not under the button.
   - Equivalent scoped approaches are fine if the result is the same: nothing in `.fix-thread` is ever under the button's box at any scroll position.
   - Must work at 390 px width.

## Tests (`tests/web/fix-nits.test.mjs`, `node --test`, no network)

1. `fileLabel`: null → the default text; a short name → unchanged; a 60-character name → ≤32 characters containing "…" and keeping the extension.
2. A rendered form (same fake-ctx approach as `tests/web/fix.test.mjs`) contains `label.fix-file` with an `input[type=file][name=file]` that isn't `hidden` or `display:none`, plus the Hebrew button text.
3. A change event with a fake file updates the name span; **הסרה** clears it.
4. Static check of `fix.css`: a rule scoped to `#screen-fix` with `position: sticky` (or the chosen approach's key property) exists; the file input's hiding uses clip/size, not `display:none`.
5. All existing tests (including `tests/web/fix.test.mjs`) pass unedited.

# Acceptance criteria

1. As above.
2. The HARD RULE check exits 0, and all verification commands pass.
3. **Post-merge, by the planner:** fresh local screenshots of the form and of a long scrolled chat at 390 px.
