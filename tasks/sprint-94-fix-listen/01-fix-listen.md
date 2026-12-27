---
id: S94-T1
stage: 1
model_class: worker
timeout_minutes: 50
review: true
allow_protected: true
depends_on: []
allowed_paths:
  - supabase/migrations/20261227000100_fix_realtime.sql
  - supabase/tests/17_fix_realtime.sql
  - docs/contract.md
  - scripts/fix-listen.ts
  - scripts/lib/fix-listen.ts
  - tests/functions/fix-listen.test.ts
context:
  - contract
  - architecture.testing
environment: null
verification:
  - npm run check:functions
  - npm run test:functions
  - npm run check:contract
  - python3 /home/ubuntu/operator/s55-check-diff.py
---

# Goal

The operator currently polls fix reports every 15 minutes. Replace that with push: Supabase Realtime `postgres_changes` on the fix tables, plus a long-running operator listener script.

Operator request (2026-12-27), quoted: "replace my 15-minute polling of fix reports with push. Add a migration that puts fix_reports and fix_messages in the supabase_realtime publication (RLS stays as it is), plus scripts/fix-listen.ts. That script is a long-running Realtime client using the service-role key from the same env/CLI fallback as fix-reports.ts. It prints one line per INSERT or UPDATE: report id, status, author kind. It must never print keys and must reconnect on drop. Tests, then push-ready."

## HARD RULE (acceptance criterion)

No specific book may appear in code, tests or config:
- no real titles;
- no ids;
- no author names;
- no allow-lists or deny-lists.

`python3 /home/ubuntu/operator/s55-check-diff.py` must exit 0.

**Standing rule:** If the spec conflicts with an existing test, STOP and report. Don't change rules to make a test pass.

**Other rules:**
- Tests never open a socket, call Supabase or touch the network. Inject the WebSocket factory, timers and key source.
- The service key is never printed, logged or written to a file, including in error messages and in the socket URL if it's ever shown. Pass every error through `redact` from `scripts/lib/fix-reports.ts`.
- No new dependencies. Implement the Realtime (Phoenix channel) protocol over the built-in Deno `WebSocket`; no `npm:`/`jsr:` supabase-js import.
- Do not change existing RLS, policies, grants, tables or RPCs.

## Change

1. **Migration `supabase/migrations/20261227000100_fix_realtime.sql`:**
   - adds `public.fix_reports` and `public.fix_messages` to the `supabase_realtime` publication;
   - idempotent: a `DO` block that creates the publication if it's missing and adds each table only if it isn't already in `pg_publication_tables`;
   - no other change. RLS is unchanged, so readers still see only their own rows through Realtime.

2. **pgTAP `supabase/tests/17_fix_realtime.sql`:**
   - both tables are in `pg_publication_tables` for `supabase_realtime`;
   - RLS is still enabled on both.
   - Follow the style of `16_fix_reports.sql`.

3. **`docs/contract.md`:** under "Fix reports", one short paragraph: both tables are published to `supabase_realtime`, and RLS still applies to subscribers.

4. **`scripts/lib/fix-listen.ts`:** pure and injectable.
   - `realtimeUrl(baseUrl, key)`: `wss://…/realtime/v1/websocket?apikey=<key>&vsn=1.0.0`. Use `ws://` for an `http://` base.
   - `joinMessage(ref)`: a `phx_join` on topic `realtime:fix-reports`. The payload has `config.postgres_changes` with `INSERT` and `UPDATE` on `public.fix_reports`, and `INSERT` on `public.fix_messages`, plus `access_token: key`.
   - `formatChange(payload)`: returns one line or null.
     - Format: `<ISO commit time> <table> <INSERT|UPDATE> report=<id> status=<status|-> author=<author|-> kind=<kind|->`.
     - For `fix_reports`, the report id is `record.id`; for `fix_messages`, it's `record.report_id`.
     - Never include the body text, image paths or user ids.
   - `listen({ url, key, connect, out, err, setTimer, clearTimer, signal })`:
     - **Heartbeat:** every 25 s, on topic `phoenix`.
     - **On socket close or error, or a `phx_error`/`phx_close` on the channel:** log one line (`reconnecting in Ns`, redacted) and reconnect with exponential backoff: 1, 2, 4 … capped at 60 s. Reset to 1 s after a successful `phx_reply` with status `ok`.
     - **A join reply with an error status:** log it, redacted, and reconnect.
     - **Stop:** when `signal` aborts.

5. **`scripts/fix-listen.ts`:** the CLI.
   - Uses `resolveConfig` from `scripts/lib/fix-reports.ts`, the same env/file/CLI-login fallback.
   - Prints a `listening` line, without the url or key.
   - Runs until Ctrl+C. Exit 2 on a config error.
   - Header usage: `deno run --allow-net --allow-env --allow-read --allow-run=npx scripts/fix-listen.ts`.

## Tests (`tests/functions/fix-listen.test.ts`, fake WebSocket and fake timers)

1. `realtimeUrl` for https and http bases; `joinMessage` has the 3 `postgres_changes` entries and the topic.
2. `formatChange` for a `fix_reports` UPDATE, a `fix_messages` INSERT, and an unrelated payload (returns null). Body text, image paths and user ids never appear in the output.
3. After open, `listen` sends the join, then a heartbeat after 25 s of fake time.
4. A fake close → one reconnect line, then a new socket after 1 s. A second close → a 2 s wait. A successful join reply resets the backoff to 1 s.
5. A join error reply → reconnect.
6. Stdout and stderr captured over all tests never contain the fake key, including when the fake socket throws an error whose message has the URL with the key.
7. Aborting `signal` closes the socket, with no further reconnects.
8. All existing tests pass unedited.

# Acceptance criteria

1. As above.
2. The HARD RULE check exits 0, and all verification commands pass.
3. **Post-merge, by the planner:**
   - on the local stack, with realtime enabled: apply the migration and run `supabase test db` for the 17 file;
   - run fix-listen against local, insert a report and a message, and see 2–3 lines;
   - restart the realtime container and see it reconnect.
