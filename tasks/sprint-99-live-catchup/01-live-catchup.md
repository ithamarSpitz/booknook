---
id: S99-T1
stage: 1
model_class: worker
timeout_minutes: 30
review: true
allow_protected: false
depends_on: []
allowed_paths:
  - public/js/live.js
  - tests/web/live-catchup.test.mjs
context:
  - architecture.frontend
  - architecture.testing
environment: null
verification:
  - npm run test:web
  - python3 /home/ubuntu/operator/s55-check-diff.py
---

# Goal

The S98 end-to-end run on the local stack found a gap. After a Realtime restart, the client's channel rejoins on its own after about 6 s, and later events arrive (725 ms). But a change made **while the socket was down** never reaches the screen until the next focus or pull-to-refresh: the book added 1 s after the restart didn't appear within 60 s.

Operator request (2026-12-27, from the user), quoted: "(2) Refetch on visibilitychange/focus/online, and resubscribe after a socket drop." and "recovery after a Realtime restart".

## HARD RULE (acceptance criterion)

No specific book may appear in code, tests or config:
- no real titles;
- no ids;
- no author names;
- no allow-lists or deny-lists.

`python3 /home/ubuntu/operator/s55-check-diff.py` must exit 0.

**Standing rule:** If the spec conflicts with an existing test, STOP and report. Don't change rules to make a test pass.

## Change (`public/js/live.js` only)

1. Track whether the channel has been subscribed before and whether it dropped since: a status of `CHANNEL_ERROR`, `TIMED_OUT` or `CLOSED` after a `SUBSCRIBED`, or a resubscribe by `ensure()`/retry.
2. When a subscribe callback reports `SUBSCRIBED` again after such a drop, whether from supabase-js's own rejoin of the same channel or from our resubscribe, call `onChange` once with the set of all six watched table names (through the existing debounce), so screens refetch what was missed.
   - The very first `SUBSCRIBED` after `start()` doesn't trigger it; the caller already loaded fresh data.
3. No other behaviour changes. Keep the existing exports, `tablesToScopes` and the backoff.

## Tests (`tests/web/live-catchup.test.mjs`, fake client and timers like `tests/web/live.test.mjs`)

1. First `SUBSCRIBED` → no `onChange`.
2. `SUBSCRIBED`, `CHANNEL_ERROR`, then `SUBSCRIBED` on the same channel → one `onChange` with all six table names.
3. `ensure()` after state `closed` → the new channel's `SUBSCRIBED` → one catch-up `onChange`.
4. A catch-up plus a real event within the debounce → a single `onChange`.
5. All existing tests (including `tests/web/live.test.mjs`) pass unedited.

# Acceptance criteria

1. As above.
2. The HARD RULE check exits 0, and all verification commands pass.
3. **Post-merge, by the planner:** the S98 two-context E2E's "add during Realtime restart" check passes within 5 s of the socket reopening.
