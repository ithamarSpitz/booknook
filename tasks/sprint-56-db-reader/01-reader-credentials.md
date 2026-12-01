---
id: S56-T1
stage: 1
model_class: hard_worker
timeout_minutes: 60
review: true
allow_protected: true
depends_on: []
allowed_paths:
  - scripts/lib/prod-db.ts
  - tests/functions/prod-db.test.ts
  - tests/functions/prod-db-reader.test.ts
  - docs/contract.md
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

Read-only operator runs connect to the production database as the dedicated role `booknook_reader` whenever its credentials are present. `--apply` runs keep the admin credentials.

The role already exists in prod. It has SELECT on all public tables and sequences, BYPASSRLS (so it sees exactly the rows the admin sees), no write privilege, and `default_transaction_read_only = on` at role level. Write safety therefore stops depending on the per-query guard alone.

Change only `scripts/lib/prod-db.ts`, its tests and the contract. Every script already goes through `openProdDb({ readOnly })`, so no caller changes. Tests use fakes only: no network, no DB.

## Changes in `scripts/lib/prod-db.ts`

1. **Env.** `loadOperatorEnv()` also reads `BOOKNOOK_READER_USER` and `BOOKNOOK_READER_PASSWORD` from BOOKNOOK_ENV_FILE. It returns them as `readerUser` / `readerPassword` only when **both** are non-empty after trim. The existing required keys and errors are unchanged. The `env` test hook accepts the same optional fields.
2. **Choice of credentials in `openProdDb`:**
   - `readOnly: true` with reader credentials → connect with `user: readerUser`, `password: readerPassword`, the same host, port, database, ssl and pool options as today.
   - `readOnly: true` without reader credentials → today's admin connection. Write one stderr line per process (not per call): `prod-db: no reader credentials, using admin with read-only guard`. If `BOOKNOOK_REQUIRE_READER=1` is set in the process env, throw `reader credentials required (BOOKNOOK_REQUIRE_READER=1)` instead.
   - `readOnly: false` → always the admin credentials, exactly as today, with no reader logic at all.
3. **Fail-closed identity check, reader only.** After today's open-time read-only checks, run one query: `select current_user as u, has_table_privilege(current_user, 'public.works', 'insert') or has_table_privilege(current_user, 'public.works', 'update') or has_table_privilege(current_user, 'public.works', 'delete') as can_write`. Expected: `u` equals the role part of `readerUser` (the text before the first `.`, because the pooler user name is `<role>.<project ref>`), and `can_write` is false. Otherwise end the connection and throw `prod DB reader check failed`.
4. **Keep everything else.** The per-query `set default_transaction_read_only = on`, the statement timeout, the open-time `show` check, the periodic re-check and the keepalive all stay for both credential kinds.
5. **Secrets.** No error message, log line or thrown error may contain either password. Connection errors are rethrown in a form that cannot include the password; postgres.js errors do not include it, but test it.

## Tests (`tests/functions/prod-db-reader.test.ts`, fakes via `postgresFactory` and the `env` hook)

- With reader credentials and readOnly → the factory gets `user = readerUser` and `password = readerPassword`, and the read-only sets are sent.
- With reader credentials and `readOnly: false` → the admin user and password, and no identity check query.
- Without reader credentials and readOnly → admin, with exactly one stderr note per process (stub the writer). With `BOOKNOOK_REQUIRE_READER=1` → throws.
- The identity check fails closed on a wrong `current_user`, on `can_write = true`, and on a query error. Each closes the connection.
- Only one of the two reader keys present → treated as absent.
- Thrown errors never contain the reader or admin password (assert on fake secrets such as `fake-reader-secret`).
- `loadOperatorEnv` reads the two keys from a temporary env file and keeps today's errors for the required keys.
- Existing `tests/functions/prod-db.test.ts` passes unchanged. Edit it only if a fake needs the new optional fields, and say so in the report.

## Contract

In `docs/contract.md`, right after the paragraph that starts "Read-only runs (`openProdDb({ readOnly: true })`) re-assert", add **Reader role (S56).** It states:
- read-only runs use `BOOKNOOK_READER_USER` / `BOOKNOOK_READER_PASSWORD` when both are set;
- `--apply` always uses the admin credentials;
- the fallback note and `BOOKNOOK_REQUIRE_READER`;
- the identity check;
- that the role has SELECT plus BYPASSRLS on public and no write privileges.

Name no passwords and no project ref.

**Standing rule:** If the spec conflicts with an existing test, STOP and report. Don't change rules to make a test pass.

# Acceptance criteria

1. The tests above pass, existing tests pass, and the type check passes.
2. No password can reach stdout, stderr or an error message.
3. `readOnly: false` behaviour is byte-for-byte today's: same options, no extra queries.
4. `python3 /home/ubuntu/operator/s55-check-diff.py` exits 0.
5. All verification commands pass.
