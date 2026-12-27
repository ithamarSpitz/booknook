---
id: S98-T2
stage: 2
model_class: hard_worker
timeout_minutes: 80
review: true
allow_protected: false
depends_on:
  - S98-T1
allowed_paths:
  - public/js/live.js
  - public/js/pull-refresh.js
  - public/js/update-check.js
  - public/js/main.js
  - public/js/fix.js
  - public/index.html
  - public/css/base.css
  - public/sw.js
  - scripts/build-site.mjs
  - tests/web/live.test.mjs
  - tests/web/pull-refresh.test.mjs
  - tests/web/update-check.test.mjs
  - tests/web/fix-live.test.mjs
  - tests/web/build-site.test.mjs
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

The app doesn't update until it is reloaded. Added books don't appear, and new fix-page messages don't appear. As an installed PWA there's no reload, so the reader has to close and reopen the app. The user's words: "It cant work this way". Make every screen stay current on its own.

Operator request (2026-12-27, from the user), quoted:
- "(1) Realtime subscriptions in the client for the user's own data (the library/shelf tables and fix_reports/fix_messages; add tables to the supabase_realtime publication as needed, RLS unchanged), with re-render on change."
- "(2) Refetch on visibilitychange/focus/online, and resubscribe after a socket drop."
- "(3) Pull-to-refresh, or a refresh control usable in standalone mode."
- "(4) New deploys reach installed PWAs without reinstalling: service worker update check on focus, then reload or a small 'new version' banner."
- "Test with 2 browser contexts: a change in one shows in the other within seconds with no reload, including standalone emulation."

S98-T1 published `shelves`, `shelf_books`, `profiles` and `recommendations`; S94 already published `fix_reports` and `fix_messages`. See the realtime section of `docs/contract.md`.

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
- No new dependencies. Use the supabase-js client from `api.getClient()` (`client.channel(...).on("postgres_changes", …)`).
- Never clobber what the reader is typing: no remount of a screen that holds a form or composer.

## Change

1. **`public/js/live.js`** (new, injectable, unit-tested). `createLive({ client, getUserId, onChange, debounceMs = 400, setTimer, clearTimer })`:
   - `start()`: one channel `booknook-live-<uid>` with `postgres_changes` (event `*`):
     - `shelves`, `shelf_books` and `recommendations` filtered `user_id=eq.<uid>`;
     - `profiles` filtered `id=eq.<uid>`;
     - `fix_reports` filtered `user_id=eq.<uid>`;
     - `fix_messages` unfiltered (RLS limits it to the reader's own).
   - Events are debounced and grouped: after `debounceMs` of quiet, call `onChange(Set<tableName>)` once.
   - `ensure()`: if there's no channel, or its state isn't `joined`/`joining`, remove it and subscribe again. Also resubscribe when the subscribe callback reports `CHANNEL_ERROR`, `TIMED_OUT` or `CLOSED`. Back off 1, 2, 4 … up to 30 s.
   - `stop()`: remove the channel and clear timers. Call it on sign-out, when there's no session.
   - Export the pure helper `tablesToScopes(set)` → `{ library, recs, fix }` booleans:
     - `library`: shelves, shelf_books, profiles;
     - `recs`: recommendations, shelf_books;
     - `fix`: fix_reports, fix_messages.
2. **`public/js/main.js`:**
   - Start live after sign-in (where `openRefresh.signedIn()` runs today); stop it when the session ends.
   - Add `softRefresh(scopes)`, used by live changes, resume and pull-to-refresh:
     - **library scope:** reload `libraryState`. If the library screen is visible, redraw it, but only if the loaded state differs (compare JSON) and no drag is in progress (skip and retry on the next refresh). Also update the menu title.
     - **recs scope** while the recs screen is visible: remount it.
     - **fix scope:** `fix.refreshBadge(ctx)`, and call the fix screen's refresh hook (item 3) when it's visible.
     - Other visible screens (removed, genres, settings, invite, search) are left alone by live events. On resume or pull they're remounted only if they hold no focused or dirty input.
   - Run `live.ensure()` and `softRefresh(all)` on `visibilitychange` → visible, `focus` and `online`, throttled to once per 2 s. Keep the existing `openRefresh` behaviour.
3. **`public/js/fix.js`:** the cleanup function returned by `mount` gets a `refresh()` property:
   - **list view:** reload reports and re-render the list;
   - **chat view:** reload the report and its messages, then re-render the thread and status/approve area. Keep the composer's text, chosen files and focus, and keep the scroll at the bottom if it was at the bottom. Mark seen as `openChat` does, if new operator messages arrived;
   - **form view:** do nothing.
   - main.js keeps that cleanup (it already passes it to `routerCtl.setCleanup`) and calls `.refresh` on it.
4. **`public/js/pull-refresh.js`** (new): `attachPullRefresh(target, { onRefresh, threshold = 70 })`, using touch events:
   - It starts only when `scrollY === 0`, no element under the finger is scrolled down, and no dialog, card (`#bk` open) or drawer is open.
   - A small indicator (`.pull-refresh`, "משכו לרענון" → "שחררו לרענון" → "מרענן…") slides down from the top.
   - On release past the threshold, `await onRefresh()`.
   - Returns a detach function. It works in both browser and standalone display mode.
5. **`public/js/update-check.js`** (new) and **`scripts/build-site.mjs`:**
   - build-site also writes `<dest>/version.json`, `{"version":"<version>"}`, the same version it stamps.
   - `createUpdateCheck({ currentVersion, fetchVersion, onNewVersion, now, minIntervalMs = 60000 })`:
     - `check()` fetches `version.json?t=<now>` with `cache: "no-store"`;
     - when the version differs from `currentVersion`, it calls `onNewVersion(v)` once.
   - `currentVersion` comes from main.js's own URL, `new URL(import.meta.url).searchParams.get("v")`. When it's null (local dev, unstamped), checks are off.
   - main.js runs `check()` on start (after 5 s), on focus and on visibility → visible.
   - It calls `navigator.serviceWorker.getRegistration()?.update()` on the same triggers.
   - **Banner:** `#update-banner` in index.html, hidden by default. Text "יש גרסה חדשה" with a button "רענון" → `location.reload()`. Fixed at the bottom, small, dismissible, in the existing tokens in `base.css`.
6. **`public/sw.js`:**
   - Bump `CACHE` to `booknook-shell-v2`.
   - Navigations fetch with `{ cache: "no-cache" }` (`fetch(req.url, { cache: "no-cache", credentials: "same-origin" })`), so an installed app never gets an HTTP-cached old `index.html` after a deploy.
   - Never cache or serve `version.json` from the cache.
   - Keep network-first and the offline fallback.

## Tests (`node --test`, no network, fake client and timers)

1. **`live.test.mjs`:**
   - the subscriptions and filters for a uid;
   - 3 events in 2 tables within the debounce → one `onChange` with both names;
   - `ensure()` resubscribes after the state goes `closed`;
   - a `CHANNEL_ERROR` callback → resubscribe with backoff;
   - `stop()` removes the channel;
   - `tablesToScopes`.
2. **`fix-live.test.mjs`** (fake ctx like `tests/web/fix.test.mjs`):
   - `refresh()` in the list view shows a new report;
   - in the chat view, it shows a new operator message and keeps the composer's text.
3. **`pull-refresh.test.mjs`:**
   - a pull past the threshold at scroll 0 calls `onRefresh` once;
   - not when scrolled, not below the threshold, not while `#bk` is open.
4. **`update-check.test.mjs`:**
   - same version → no call;
   - a new version → one call, even if checked twice;
   - throttled by `minIntervalMs`;
   - a null `currentVersion` → no fetch.
5. **`build-site.test.mjs`:** build into a temp dir with version `abc123` → `version.json` has it, and the module refs are still stamped.
6. All existing web tests pass unedited.

# Acceptance criteria

1. As above.
2. The HARD RULE check exits 0, and all verification commands pass.
3. **Post-merge, by the planner:** a local stack with realtime and two browser contexts (one with `display-mode: standalone` emulation). A book added, moved or removed, and a fix message posted by the operator CLI, each show up in the other context within 5 s with no reload. The 390 px screenshots include the pull-to-refresh indicator and the new-version banner.
