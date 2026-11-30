---
id: S54-T16
stage: 13
model_class: worker
timeout_minutes: 75
review: true
allow_protected: true
depends_on:
  - S54-T13
allowed_paths:
  - scripts/lib/prod-db.ts
  - tests/functions/prod-db.test.ts
  - docs/contract.md
context:
  - contract
  - architecture.testing
environment: null
verification:
  - npm run check:functions
  - npm run test:functions
  - npm run check:contract
---

# Goal

Make `openProdDb({ readOnly: true })` actually read-only through the Supabase pooler, including after reconnects. Scripts only. Spend few tokens.

Live facts, checked 2026-11-30 against the real server through the pooler (port 5432, user `postgres.<ref>`):
- Startup parameters are ignored. Both `connection: { default_transaction_read_only: "on" }` and `connection: { options: "-c default_transaction_read_only=on" }` give `show transaction_read_only` = `off`.
- The server **does** report `default_transaction_read_only` through ParameterStatus: `off` at every connection start, and the new value after a `SET`.
- So S54-T14's start check fails closed: `openProdDb` throws "prod DB connection is not read-only", because the check runs before the `set`. Its `idle_timeout: 30` also forces a reconnect after every 30 s idle, and every reconnect is a new session that is not read-only.
- postgres.js queries are lazy: a ``sql`...` `` is sent only when executed (`then`/`await`, `execute`, `values`, `raw`, `cursor`, `forEach`, `describe`). Nested fragments are never executed on their own.

1. **Re-assert read-only on every executed query.** In the read-only wrapper, when a top-level query is *executed* (not when it is created), first execute ``sql`set default_transaction_read_only = on` `` synchronously in the same tick, then let the caller's query proceed. With `max: 1`, postgres.js queues both in order and writes them together, so after any reconnect the first statement on the new session is the `set`.
   - Do this by wrapping the returned query object's execution entry points, not by calling `.then` on it.
   - Fragments must stay lazy and must not trigger a `set`.
   - Cover `sql.unsafe(...)` the same way.
   - For `sql.begin(...)`, issue the `set` before the BEGIN, and make sure the queries inside the transaction callback still work.
   - The `set` statement itself and the internal check queries must not recurse.
2. **Fail-closed detector.**
   - Track the latest reported `default_transaction_read_only` and whether a `set` has been sent since the latest connection start. A report of `off` at connection start is expected; the `set` that follows turns it `on`.
   - If a caller query completes while the latest report is `off` and a `set` was already sent on that connection, record failure. The next query rejects with "prod DB connection is not read-only".
   - Keep the `show transaction_read_only` check at open, but run it *after* the first `set`. Keep the 200-query re-check.
3. **Connection settings.**
   - Remove `idle_timeout`.
   - Keep `max_lifetime: 600` and `connect_timeout: 15`.
   - Drop the ignored startup parameters (`connection.default_transaction_read_only`). Instead, `statement_timeout` is set by a second statement executed with the `set`, as `set statement_timeout = <ms>`. Both statements are sent together.
   - While the `sql` is open, run a keepalive ``select 1`` every 60 s (injectable interval and timers for tests), through the wrapper so it is also preceded by the `set`. Use `Deno.unrefTimer` so the keepalive never keeps the process alive, and clear it in `sql.end()`.
4. **Contract.** Replace the S54-T14 read-only sentence in `docs/contract.md` with: read-only runs re-assert `default_transaction_read_only = on` before every executed query (the pooler ignores startup parameters), verify it at open, through reported parameters and every 200 queries, abort when it is off, and send a keepalive every 60 s.
5. `readOnly: false` (the `--apply` paths) gets only the connection settings in item 3, without the keepalive, and no wrapper.

# Acceptance criteria

`prod-db.test.ts`, with an injectable `postgres` factory and a fake connection that records the statement order and simulates ParameterStatus and reconnects (no real DB, no network):
1. Each executed top-level query is preceded by the `set` in the recorded order. Creating a fragment, or nesting it, sends nothing.
2. **Reconnect:** after a simulated connection drop and reconnect (new session reports `off`), the very first statement on the new connection is the `set` (and the statement_timeout set), and then the caller's query.
3. A report of `off` after a `set` on the same connection makes the next query reject with the not-read-only error. A report of `off` at connection start followed by `on` after the `set` does not.
4. `openProdDb` runs the `set` before the open-time `show` check. A fake answering `off` to `show` after the `set` rejects and calls `end()`.
5. `sql.unsafe` and `sql.begin` are covered by items 1 and 3.
6. The keepalive fires on the injected interval, goes through the wrapper, and is cleared by `end()` (no leaked timers).
7. `readOnly: false`: no `set`, no wrapper, no keepalive.
8. Existing tests pass; update the T14 tests that asserted startup parameters or `idle_timeout`, and name them in the report.
9. All verification commands pass.
