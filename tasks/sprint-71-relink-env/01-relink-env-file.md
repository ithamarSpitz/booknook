---
id: S71-T1
stage: 1
model_class: worker
timeout_minutes: 30
review: true
allow_protected: true
depends_on: []
allowed_paths:
  - scripts/relink.ts
  - tests/functions/relink-env-file.test.ts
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

The user's `set-password.sh` writes `RELINK_DB_USER` and `RELINK_DB_PASSWORD` into `BOOKNOOK_ENV_FILE`, as for the reader credentials. Live `scripts/relink.ts` reads them only from the process env (`deps.env` = `Deno.env`, about lines 526 and 593–595). The host comes from process `TORIMITOR_DB_HOST` (about line 417). So a live run would not see what the user set.

Operator decision (2026-12-02), quoted: "Env: option (a), as a small S71 after S70. Live reads RELINK_DB_USER/RELINK_DB_PASSWORD and the host from BOOKNOOK_ENV_FILE via readEnvFile, with process env as an override. Keep the refusal rules (exit 2 if absent; never the admin password, i.e. refuse if RELINK_DB_USER resolves to the admin user). Tests: file-only, env override, both absent → exit 2, admin user → exit 2."

Operator (2026-12-02), quoted: "Your addition is approved: RELINK_MODE comes only from process env, and the file can never switch a run to live."

## HARD RULE (acceptance criterion)

No specific book may appear in code, tests or config:
- no real titles (English or Hebrew);
- no Simania or Hardcover ids;
- no author names;
- no allow-lists or deny-lists.

`python3 /home/ubuntu/operator/s55-check-diff.py` must exit 0.

**Standing rule:** If the spec conflicts with an existing test, STOP and report. Don't change rules to make a test pass.

Tests never read a real env file or open a DB: the env file reader and connect are injected or pointed at a temp file with invented values.

## Change (`scripts/relink.ts` only)

1. **Live credential resolution:**
   - **Each value:** `RELINK_DB_USER`, `RELINK_DB_PASSWORD` and the DB host (`TORIMITOR_DB_HOST`) are resolved as the process env value if non-empty, else the `BOOKNOOK_ENV_FILE` value read with `readEnvFile` from `scripts/lib/prod-db.ts`.
   - **Mode:** `RELINK_MODE` stays **process env only**. The env file never switches a run to live.
2. **Refusal rules, kept (exit 2, before any connection):**
   - **No mode:** `RELINK_MODE` is not `live`.
   - **No credentials:** the resolved user or password is absent.
   - **Admin user:** the resolved user is the admin DB user. That's the user prod-db's admin connection uses; reuse its constant or config, don't hard-code a new literal.
   - **Never the admin password:** `TORIMITOR_DB_PASSWORD` is never used as a fallback.
   - **Unreadable env file:** a missing or unreadable `BOOKNOOK_ENV_FILE` while the process env lacks the values → exit 2.
3. **Dry mode is unchanged.**

## Tests (`tests/functions/relink-env-file.test.ts`)

- **File only:** the values only in the (temp) env file → live connects with them. Use a stubbed connect that records the user, password and host.
- **Env override:** the process env values win over the file.
- **Both absent:** neither the file nor the env has them → exit 2, no connect, even with `TORIMITOR_DB_PASSWORD` set.
- **Admin user:** the resolved user equals the admin user → exit 2, no connect.
- **Mode from file:** `RELINK_MODE=live` only in the file → exit 2.

All existing tests pass unedited.

## Contract

In the "Relink job" section: live credentials come from the env file, with process env as an override; `RELINK_MODE` comes from process env only; and an admin user is refused.

# Acceptance criteria

1. As above.
2. The HARD RULE check exits 0, and all verification commands pass.
