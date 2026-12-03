---
id: S75-T1
stage: 1
model_class: hard_worker
timeout_minutes: 90
review: true
allow_protected: true
depends_on: []
allowed_paths:
  - public/js/already-shelved.js
  - public/js/add-book.js
  - public/js/recs.js
  - public/js/library.js
  - public/js/api.js
  - tests/web/api-call-function.test.mjs
  - public/css/add-book.css
  - supabase/functions/add-book/index.ts
  - supabase/functions/_shared/types.ts
  - public/js/contract.js
  - tests/web/already-shelved.test.mjs
  - tests/web/add-book.test.mjs
  - tests/functions/add-book-handler.test.ts
  - tests/functions/add-book-existing.test.ts
  - tests/ui/already-shelved.html
  - tests/ui/already-shelved-harness.js
  - docs/contract.md
context:
  - contract
  - architecture.testing
environment: null
verification:
  - npm run check:functions
  - npm run test:functions
  - npm run test:web
  - npm run check:contract
  - python3 /home/ubuntu/operator/s55-check-diff.py
---

# Goal

Adding a book that is already on one of the user's shelves (for example, it's on "read" and the user adds it to "want to read") now shows an error-like toast: "הספר כבר בספרייה שלך" (`add-book.js:17`, the 409 path). From the recommendation and genre card, it even shows the server's English message. Replace that with a dialog.

User request (2026-12-02, via the operator, summarised faithfully): instead of the error, show a dialog with EXACTLY two buttons.
1. **"Already shelved, show me where it is":**
   - it closes the dialog and navigates to the shelf holding the book;
   - it scrolls that shelf (horizontally, if it's a row) until the book is visible, e.g. at the end of a long shelf;
   - it gives the book a minimal, brief highlight;
   - the whole scroll + show takes at most 1.5–2 s.
2. **"Move it to this shelf":** it moves the book to the target shelf, reusing moveBook / applyOptimisticBookMove from card.js/data.js with the same optimistic + rollback behaviour, and confirms quietly.

No third option, and no plain error toast for this case. Hebrew labels in the app's tone. prefers-reduced-motion skips the smooth scroll and keeps the highlight. Horizontal scrolling must work in RTL.

## Scope rule (explicit, after attempt 1 failed on it)

**No file outside `allowed_paths` may be left in the worktree.** That includes tool artefacts such as `.playwright-mcp/`, screenshots, logs and temp files. Delete them before finishing.

## HARD RULE (acceptance criterion)

No specific book may appear in code, tests or config:
- no real titles (English or Hebrew);
- no Simania or Hardcover ids;
- no author names;
- no allow-lists or deny-lists.

Fixtures (including the UI harness) are invented. `python3 /home/ubuntu/operator/s55-check-diff.py` must exit 0.

**Standing rule:** If the spec conflicts with an existing test, STOP and report. Don't change rules to make a test pass. The only exceptions are the named changes below.

Tests never call providers or a real DB. No new runtime dependencies.

## Planner reading (stated, per the request; approved by the operator 2026-12-02)

1. **What "already shelved" means:** whatever the server's 409 says. The DB trigger raises it for the **same edition** (`shelf_books_pkey`) **and** for the **same work under another edition** (`shelf_books_user_work_key`, schema migration ~line 267–276). Both get the dialog. The existing copy can be a different edition, so the server must say which copy and where (change 1).
2. **Target shelf** = the shelf the user tried to add to.
   - **The existing copy is already on that same shelf:** a "move" makes no sense, and the dialog must have exactly two buttons. So **no dialog**: run "show me" directly (navigate, scroll, highlight) with one quiet line, e.g. "הספר כבר על המדף הזה". No error styling.
3. **Add paths found by grep:**
   - **(a) the search picker:** `addBookToShelf` in `add-book.js`;
   - **(b) the recommendation/genre card shelf pick:** `onPickShelf` in `recs.js` `openRecommendationCard`. Genre shelves open the same card (`library.js` ~line 423).
   - **Not affected:** the book card's move select (`card.js`) is a move, not an add, and can't return 409. Re-grep `ADD_BOOK` to confirm there's no other caller.

## Change

1. **Server `supabase/functions/add-book/index.ts`:** on the duplicate 409, also return where the existing copy is: `{ error: "Book is already on a shelf.", existing: { simania_id, shelf_id } | null }`.
   - **Lookup:** with `callerDb` (the user's own rows, RLS), find the user's shelf_books row whose `simania_id` equals the edition's, or else whose edition has the same `work_id`.
   - **Failure:** a failed or empty lookup gives `existing: null`, never a 500.
   - Update `AddBookConflict` (or an equivalent type) in `_shared/types.ts` and the JSDoc in `public/js/contract.js`.
   - **Build the 409 response inline in add-book:** `errorResponse` (`_shared/utils.ts`) serializes only `{ error }`, and other functions use it. So add-book builds its 409 response itself, with the same status, the same headers and the same CORS as `errorResponse`. **`_shared/utils.ts` is not edited.** Operator, quoted: "The inline 409 response in add-book (same status, headers and CORS as errorResponse, utils.ts untouched) is fine."
2. **New module `public/js/already-shelved.js`:**
   - **`openAlreadyShelvedDialog({ targetShelfId, existing, ctx })`** renders a modal with a **message element plus exactly two buttons**.
     - **User correction (2026-12-02, via the operator), quoted:** "The dialog has its own message text, and the two buttons are short:
       - Message (dialog body): "This book is already shelved", e.g. "הספר הזה כבר נמצא על מדף" (it may name the current shelf, e.g. "…על המדף 'קראתי'", if that's simple).
       - Button 1: "Take me to it" / show me where it is, e.g. "הראה לי איפה".
       - Button 2: "Move this book here", e.g. "העבר לכאן".
       The message must NOT be inside the first button's label. Still exactly two buttons."
     - **Implement:**
       - a message element (e.g. `<p class="already-shelved-msg">`), "הספר הזה כבר נמצא על המדף '<current shelf name>'", or "הספר הזה כבר נמצא על מדף" when the name is unknown;
       - button 1 "הראה לי איפה";
       - button 2 "העבר לכאן".
     - Escape or a backdrop click closes it with no action. No third button.
   - **`showBookOnShelf(ctx, { simaniaId, shelfId })`:**
     - navigate to the library route if needed;
     - find `.shelf[data-shelf-id] .book[data-simania-id]`;
     - `scrollIntoView({ block: "center", inline: "nearest", behavior })`. `behavior` is `"smooth"`, or `"auto"` under `prefers-reduced-motion: reduce`. This is the native API, so it works in RTL rows (`.row` has `overflow-x: auto`);
     - add a highlight class, e.g. `.found-flash`: a brief outline or glow of ~900 ms, defined in `add-book.css` with a reduced-motion variant that keeps a static outline and drops the animation;
     - remove the class when the animation ends, or after a timeout (≤ 1.2 s) if `animationend` never fires;
     - **≤ 2 s in total from the click to the highlight ending.** Expose the timing points, e.g. `performance.mark`, so the harness can measure them.
   - **`moveExistingToShelf(ctx, existing, targetShelfId)`:** the same behaviour as `card.js`'s move:
     - snapshot, then `applyOptimisticBookMove` (from `data.js`) to position 0, then `moveBook(client, existing.simania_id, targetShelfId, 0)`, then `notifyShelvesChanged()`;
     - on success, a quiet toast, e.g. "הספר הועבר למדף …", plus the same rating prompt rule as `card.js` (`shouldPromptRating`);
     - on failure, restore the snapshot and show the move error message.
   - **Server location wins (operator, 2026-12-02, after the attempt-3 review):** when the 409 carries `existing` (simania_id + shelf_id), **use it as-is**. Navigate to `existing.shelf_id` and target `existing.simania_id`, and move that copy. Local library state is only used to wait for or locate the rendered tile, never to override the server's shelf or edition.
   - **Unknown location:** only if `existing` is null, reload the library state once via the ctx, then look up by `simania_id` and then by `work_id`. If it's still not found, show a single quiet line, e.g. "הספר כבר בספרייה שלך", and no dialog. That's the only remaining use of the old message.
3. **`add-book.js` `addBookToShelf`:** on a 409, keep today's pending-row removal (`removePendingAdd`), and **don't** call `ctx.showToast(addErrorMessage(err))`. Pass the error's `existing` (carried on the thrown error object from `callAuthenticatedFunction` / `callAddBook`) to the already-shelved flow. Other errors are unchanged.
4. **`recs.js` `onPickShelf`:** on a 409 from ADD_BOOK, revert the select as today, close the card, then run the same already-shelved flow with `targetShelfId = shelfId`. Other errors are unchanged.
5. **`public/js/api.js` `callFunction` (added after the attempt-3 review; operator, 2026-12-02):** on a non-OK response, the thrown `Error` additionally carries `err.status = res.status` and, when the parsed body has an `existing` field, `err.existing = json.existing`. The message is unchanged, and success is unchanged. **No other behaviour change.**
   - **Why:** the recs/genre path calls ADD_BOOK through `api.callFunction`, which today discards the status and `existing`. So that path can't tell a 409 from other errors or use the server's location.
   - **Test:** `tests/web/api-call-function.test.mjs` with a stubbed fetch: a 409 with `existing` → the thrown error has `status: 409` and the same `existing`; a 500 → `status: 500` and no `existing`; success returns the json as today.
6. **`library.js`:** only what's needed to expose navigation, scroll and lookup to the new module, if anything. Keep it minimal.

## Existing tests (named planner changes, approved by the operator 2026-12-02)

Complete list. The planner grepped `tests/web` and `tests/functions` for every exact 409 body or toast assertion: `already on a shelf`, `DUPLICATE_MSG`, `toasts[`, `status, 409`. These are the only three to change. Every other 409 assertion found belongs to link-edition, invite-user or unlinked-status, which this task doesn't touch, and asserts the status only.

1. **`tests/web/add-book.test.mjs` ~line 487**, in "on 409 restores the pre-add library and does not delete the existing copy": `assert.equal(ctx.box.toasts[0], DUPLICATE_MSG)` contradicts the request. Change **that one assertion only**, so that no duplicate toast is shown and the already-shelved flow is invoked. The library assertions in that test stay.
2. **`tests/functions/add-book-handler.test.ts` ~line 38**, in "add-book maps only the named duplicate-book conflict to 409": `assertEquals(await response.json(), { error: "Book is already on a shelf." })` → the same `error` plus `existing` (null with that test's FakeDb, or the found copy if the FakeDb supports the lookup).
3. **`tests/functions/add-book-handler.test.ts` ~line 131**, in "add-book maps an English-edition duplicate to 409": the same body assertion → the same `error` plus `existing`. Nothing else in that test changes. (Planner correction: the first brief wrongly said this test asserts only the status. Operator approval, 2026-12-02: "approved. The third named change is the ~131 body assertion → the same error plus existing; nothing else in that test changes.")

**Unchanged:** `addErrorMessage` and its test (~line 408, `addErrorMessage({status:409}) === DUPLICATE_MSG`) stay as they are; the function remains valid.

Any other existing-test failure: STOP and report.

## New tests

- **`tests/web/already-shelved.test.mjs`** (DOM stubs, as in the existing web tests):
  - **Structure:** the dialog has a message element plus **exactly 2 buttons**. Their labels are exactly "הראה לי איפה" and "העבר לכאן" (short: each ≤ 3 words). Neither button's label contains the message text, and the message element contains "כבר נמצא על".
  - **Show:** it calls `scrollIntoView` on the right tile with `inline: "nearest"`, applies the highlight class and then removes it (fake timers or a dispatched `animationend`). Under reduced motion, `behavior: "auto"`.
  - **Move:** `moveBook` is called with `(existing.simania_id, targetShelfId, 0)` and the optimistic state shows the book on the target. On failure, the snapshot is restored and the error is shown.
  - **Same shelf:** no dialog, and "show me" runs directly.
  - **Existing not found** after a reload → the quiet line only.
  - **The 409 path in both `addBookToShelf` and the recs `onPickShelf`** no longer shows the old toast (or the English server message), and opens the flow.
- **Server location wins:** a 409 whose `existing.shelf_id` differs from where the stale local state shows the book → show and move use the server's shelf_id and simania_id.
- **Recs path:** recs `onPickShelf` with `api.callFunction` throwing `{status: 409, existing}` → the dialog opens with that `existing`, and there's no toast.
- **`tests/functions/add-book-existing.test.ts`:** the 409 body has `existing` for a same-edition duplicate and for a same-work duplicate (FakeDb rows), and `existing: null` when the lookup fails.

## UI harness (for the planner's browser check)

`tests/ui/already-shelved.html` + `tests/ui/already-shelved-harness.js`: a static page, served from the repo root, that loads the real `public/css/*.css` and `public/js/already-shelved.js`. It:
- renders an invented library with a long shelf (≥ 25 books, wider than the viewport) in RTL, with the target book **last**;
- stubs `moveBook` and the ctx with no network, ever;
- by URL param `?flow=show|move|same&step=before|dialog|after`, drives each flow automatically;
- records `performance` marks for the click → highlight start → highlight end;
- writes the measured durations into an element `#timings` and into `document.title`.

It isn't part of `test:web`; it exists for headless-Chrome screenshots.

## Contract

In the add-book section: the 409 body's `existing`; the already-shelved dialog (two actions, same-shelf behaviour); and that 409 never shows an error toast.

## Amendment after the attempt-3 review (operator, 2026-12-03): stale local state

The attempt-3 review failed on two findings. These are now acceptance criteria, quoted:

> 1. "The authoritative server location cannot be revealed when the user is already on the library route and local state lacks that exact shelf/edition. A non-null `existing` skips reload at already-shelved.js:49, while the same-route branch only redraws at already-shelved.js:118. Production redraw does not fetch data—reload is separate at main.js:86. Consequently an authoritative copy added in another tab, or a different server-reported edition absent from stale state, never produces a tile; reveal silently returns `false`. This violates the server-location-wins and show/scroll/highlight requirements, including same-shelf direct reveal. The stale-state test is a false positive: it installs no matching tile and merely checks the selector text after 700ms at already-shelved.test.mjs:181; it never proves successful scrolling or highlighting."
>
> 2. "The same missing-authoritative-edition case also breaks optimistic move. moveExistingToShelf:167 applies the move to current stale state without reload. If the server-reported `simania_id` is absent, `applyOptimisticBookMove` returns unchanged at data.js:198. The RPC can succeed, but the target shelf never shows the optimistic book and subsequent shelf notification only repaints stale state. The test at already-shelved.test.mjs:315 changes only the shelf location while retaining the same edition, so it misses this required server-edition case."

Operator decision (2026-12-03), quoted:
"1. Stale state: if the server's `existing` (shelf_id + simania_id) isn't present in local state, reload the library state from the server (one fetch) before reveal and before move. This applies on the same route too. Server location wins.
2. The show timing bar still holds: ≤2s total, including the reload (measure it in the UI check).
3. An honest test for reveal: local state lacks the shelf/edition, the server returns it; after reveal, the tile for the server's edition exists on the server's shelf and has the highlight class. Not a selector-text check.
4. An honest test for move: the server's existing simania_id differs from the local copy; after move, the target shelf shows the server's edition, and the old local copy isn't duplicated."

### Change

**In `public/js/already-shelved.js`,** before reveal (`showBookOnShelf`) and before move (`moveExistingToShelf`):
- If the local library state has no row with `shelf_id === existing.shelf_id` and `simania_id === existing.simania_id`, reload the library state from the server **once**, through the same ctx reload the null-`existing` path already uses, before acting. Then render.
- This applies on the library route too: a redraw alone isn't enough.
- **Server location wins:** after the reload, act on `existing` as-is.

**If the server's copy is still absent after the reload:**
- Reveal shows the quiet line ("הספר כבר בספרייה שלך") and returns, with no exception.
- Move still calls `moveBook(existing.simania_id, targetShelfId, 0)`. After success, it reloads once more instead of relying on the optimistic state.

**At most one reload** per user action before acting. When local state already has the server's copy, there's no reload (today's behaviour).

**Timing:** the ≤ 2 s show bar (click → highlight end) includes the reload. The UI harness gets a reload stub with a realistic delay (e.g. 300 ms) and a stale-state flow (`?flow=show-stale` and `?flow=move-stale`), and records the same marks.

### Tests (`tests/web/already-shelved.test.mjs`)

- **Replace** the stale-state reveal test (~line 181), which the review proved to be a false positive. It's a test this task added, so replacing it is allowed.
- **Reveal, stale:** local state lacks the shelf/edition; the ctx reload returns state with the server's edition on the server's shelf.
  - After reveal, the tile `.shelf[data-shelf-id=<server shelf>] .book[data-simania-id=<server id>]` **exists**, `scrollIntoView` was called **on that tile**, and it **has the highlight class**.
  - The reload was called exactly once. **Not a selector-text check.**
- **Reveal, fresh:** local state has the server's copy → no reload call.
- **Move, stale:** the server's `existing.simania_id` differs from the local copy's (same work).
  - After move, the target shelf shows the **server's** edition.
  - The old local copy isn't duplicated: the work appears exactly once across shelves.
  - `moveBook` was called with the server's simania_id.
- **Reload failure:** the reload throws → no crash, the quiet line is shown, and no move RPC runs for reveal.

**All other existing tests pass unedited.** If one conflicts, STOP and report.

### Acceptance

Both review findings above are resolved. The UI check (by the planner, after merge) measures show ≤ 2 s including the reload, also under reduced motion and in the stale flows.

# Acceptance criteria

1. As above.
2. The HARD RULE check exits 0, and all verification commands pass.
3. **Post-merge, by the planner:**
   - headless Chrome on the harness, both flows plus same-shelf, with the book at the end of a long RTL shelf;
   - screenshots before, during and after into `runs/s75-ui/`;
   - the measured show duration ≤ 2 s, and also under reduced motion.
4. **This is an app change** (client + the add-book function). It reaches users only when the user merges and deploys.
