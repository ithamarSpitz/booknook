---
id: S54-T14
stage: 11
model_class: worker
timeout_minutes: 60
review: true
allow_protected: true
depends_on:
  - S54-T12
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

Keep every connection `openProdDb({ readOnly: true })` opens read-only, including reconnects, and fail closed if it is not. Also make a dead connection fail fast instead of hanging. Scripts only. Spend few tokens.

Today `openProdDb` (`scripts/lib/prod-db.ts`) creates `postgres({..., max: 1})` and then runs `set default_transaction_read_only = on` **once**. A live run showed the pooler closing the idle connection after about 13 minutes, and postgres.js transparently reconnected. The new connection does **not** get that `set`, so after a reconnect a "read-only" run is no longer read-only.

1. **Per-connection read-only.** When `readOnly` is true, pass postgres.js `connection: { default_transaction_read_only: "on", statement_timeout: "<ms>" }` (startup parameters sent on every new connection). `statement_timeout` defaults to 60000 ms, overridable through an option. Keep the existing `set` as well; it is harmless. When `readOnly` is false (the `--apply` paths), behavior is unchanged apart from item 3.
2. **Fail-closed checks** (readOnly only). The pooler may drop startup parameters, so verify against the server:
   - (a) Right after opening, run `show transaction_read_only`. If the value is not `on`, call `sql.end()` and throw `Error("prod DB connection is not read-only")`.
   - (b) Pass `onparameter(key, value)`. Since PostgreSQL 14 the server reports `default_transaction_read_only` on every new connection. If a report says anything other than `on`, record it; the next query must throw the same error. Fail closed: if postgres.js cannot reject from the callback, wrap the returned `sql` so every query first checks the recorded flag.
   - (c) Additionally re-run the `show` check every 200 queries through that wrapper, in case the pooler does not relay ParameterStatus.
   The wrapper must keep the `Sql` type and the tagged-template, fragment (nested `sql\`...\``), `sql.end` and `sql.begin` behavior that callers rely on. Do not call `.then` on fragments. If a correct wrapper is not possible, stop and report it instead of guessing.
3. **Dead connections fail fast** (both modes): `idle_timeout: 30` (s), `max_lifetime: 600` (s), `connect_timeout: 15` (s).
4. **Contract.** One sentence in `docs/contract.md` (operator scripts section): read-only runs set read-only per connection, verify it against the server at start, on each reported parameter change and every 200 queries, and abort if it is not on.

# Acceptance criteria

1. `prod-db.test.ts`, with an injectable `postgres` factory (add a parameter or a module-level test hook; no real DB, no network):
   - `readOnly: true` passes `connection.default_transaction_read_only === "on"`, a `statement_timeout`, `idle_timeout`, `max_lifetime` and `connect_timeout`;
   - a fake server answering `show transaction_read_only` with `off` makes `openProdDb` reject and calls `end()`;
   - an `onparameter("default_transaction_read_only", "off")` callback makes the next query reject;
   - the 200-query re-check runs; a fake that flips to `off` is detected;
   - `readOnly: false` sets no read-only parameter and runs no check;
   - nested fragments still work through the wrapper.
2. Existing tests pass.
3. All verification commands pass.
