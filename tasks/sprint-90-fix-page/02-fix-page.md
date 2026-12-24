---
id: S90-T2
stage: 2
model_class: hard_worker
timeout_minutes: 70
review: true
allow_protected: false
depends_on:
  - S90-T1
allowed_paths:
  - public/js/fix.js
  - public/css/fix.css
  - public/index.html
  - public/js/main.js
  - tests/web/fix.test.mjs
context:
  - contract
  - architecture.frontend
  - architecture.testing
environment: null
verification:
  - npm run test:web
  - npm run check:contract
  - python3 /home/ubuntu/operator/s55-check-diff.py
---

# Goal

Build the reader-facing "fix page" on top of S90-T1's schema: route `#fix`, menu item **תיקונים ושיפורים**, with a badge.

User request (2026-12-25, relayed by the operator), quoted:
- "A signed-in user sends a bug report or edit suggestion: text plus an optional screenshot."
- "Each report shows a thread with status: new → explained (our reply with why and what we can do) or proposed (mockup image plus text, with Approve / Comment buttons) → approved → in progress → done."
- "A badge appears when a reply or proposal is waiting. No email."
- "Each report is its own chat. Messages go both ways, any number, with an optional image on any message from either side. Status sits on the chat."

The schema, RPC names, bucket and path rule come from `docs/contract.md` ("Fix reports") and `public/js/contract.js` (`ROUTES.FIX`, `RPCS.*FIX*`, `FIX_BUCKET`), as merged in S90-T1. Read those; don't redefine them.

## HARD RULE (acceptance criterion)

No specific book may appear in code, tests or config:
- no real titles;
- no ids;
- no author names;
- no allow-lists or deny-lists.

`python3 /home/ubuntu/operator/s55-check-diff.py` must exit 0.

**Standing rule:** If the spec conflicts with an existing test, STOP and report. Don't change rules to make a test pass.

**Other rules:**
- Hebrew UI, RTL.
- No new dependencies and no framework; follow the existing screen-module pattern (`invite.js`: `mount(root, ctx)`, `escapeHtml`, `ctx.api.getClient()`).
- No email anywhere.

## Change

1. **`public/index.html`:**
   - add `<section id="screen-fix" class="screen" data-route="fix" hidden><div class="screen-inner"></div></section>`;
   - add a menu link `<a href="#fix">…תיקונים ושיפורים<span class="fix-badge" hidden></span></a>`, with a small inline SVG icon (wrench or speech bubble) in the same style as the others, placed before הזמנת חברים;
   - link `css/fix.css`.

2. **`public/js/main.js`:**
   - register `ROUTES.FIX` → the `screen-fix` section and the `fix.js` module, like the other routes;
   - after sign-in and on each route change, call `fix.refreshBadge(ctx)`, which shows the badge with the count of waiting chats or hides it;
   - don't change other routes' behaviour.

3. **`public/js/fix.js`** exports:
   - **Pure helpers** (unit-tested):
     - `validateFixForm({kind, title, body, file})`: kind is `bug`|`suggestion`; title 1–120 characters after trim; body ≤4000; text or image required; file, if present, png/jpeg/webp and ≤5 MB. Hebrew error messages.
     - `imagePath(userId, reportId, file)`: returns `<userId>/<reportId>/<uuid>.<ext>`.
     - `waitingCount(reports)`: the number of reports where `last_operator_at` is set and is later than `user_seen_at` (or `user_seen_at` is null).
     - `statusLabel(status)`, in Hebrew: חדש, הוסבר, הוצעה הצעה, אושר, בטיפול, הושלם.
     - `canApprove(report)`: true when `status === 'proposed'`.
   - **`mount(root, ctx)`:**
     - **List view:** "דיווח חדש" button, then the reader's chats (newest `updated_at` first). Each row shows the title, a kind chip (תקלה / הצעה לשיפור), the status label and a dot when waiting.
     - **New-report form:** kind radio, title, text, optional image.
       - **Submit:** if there's an image, call `create_fix_report` without it first to get the id, upload to `FIX_BUCKET` at `imagePath(...)`, then insert a user message with the image.
       - **Or:** upload under `<uid>/pending/<uuid>.<ext>` and pass `p_image_path`. Pick one and test it. Both satisfy the path rule.
     - **Chat view** (`#fix` with an in-screen selection; no new routes):
       - messages in time order, user on one side and operator on the other;
       - images shown via `createSignedUrl` (60 min), never public URLs;
       - status label at the top;
       - a composer with text plus an optional image (both sides may attach images).
       - When `canApprove`, show **אישור** (`approve_fix_proposal`) and **הערה** (focuses the composer).
       - Opening a chat calls `mark_fix_report_seen`, then refreshes the badge.
     - Plain error toasts via `ctx.showToast`; no crash on network errors.
   - `refreshBadge(ctx)`: selects `id,last_operator_at,user_seen_at` from `fix_reports` (RLS limits it to the reader's own) and updates `.fix-badge`.

4. **`public/css/fix.css`:** chat bubbles, chips and the badge, in the existing design tokens from `base.css`. Must work at phone width.

## Tests (`tests/web/fix.test.mjs`, `node --test`, no network)

1. `validateFixForm`: each rule (missing title, too long, no text and no image, bad mime, >5 MB, ok).
2. `imagePath`: shape, and the extension taken from the mime type.
3. `waitingCount`: null `last_operator_at` → 0; null `user_seen_at` → counted; seen after → not counted.
4. `statusLabel`: all 6 statuses; `canApprove` only for `proposed`.
5. `mount` with a fake `ctx.api.getClient()` (stubbed `from`/`rpc`/`storage`):
   - the list renders;
   - submit calls the RPC and storage with an `<uid>/…` path;
   - opening a chat calls `mark_fix_report_seen`;
   - the approve button appears only for `proposed` and calls `approve_fix_proposal`.
6. All existing web tests pass unedited.

# Acceptance criteria

1. As above.
2. The HARD RULE check exits 0, and all verification commands pass.
3. The reviewer checks the screen in the browser at phone width if the app can run locally; if it can't, it says so.
