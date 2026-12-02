---
id: S72-T1
stage: 1
model_class: worker
timeout_minutes: 30
review: true
allow_protected: true
depends_on: []
allowed_paths:
  - scripts/relink.ts
  - scripts/relink-revert.ts
  - tests/functions/relink-revert-env.test.ts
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

S71 made live `relink.ts` resolve `RELINK_DB_USER`, `RELINK_DB_PASSWORD` and `TORIMITOR_DB_HOST` from `BOOKNOOK_ENV_FILE`, with process env as an override. `scripts/relink-revert.ts --apply` still reads them from process env only (about lines 129–143). After the user's `set-password.sh` writes them to the env file, an applied revert would refuse with exit 2.

The operator requires revert to be ready before the live run: "keep `relink-revert --run <id>` ready". So revert must resolve credentials exactly as live relink does.

Operator (2026-12-02), quoted: "go on S72. Revert must be ready before live, not improvised."

S71 operator decision (2026-12-02), quoted: "Live reads RELINK_DB_USER/RELINK_DB_PASSWORD and the host from BOOKNOOK_ENV_FILE via readEnvFile, with process env as an override. Keep the refusal rules (exit 2 if absent; never the admin password, i.e. refuse if RELINK_DB_USER resolves to the admin user)." Also: "RELINK_MODE comes only from process env, and the file can never switch a run to live."

## HARD RULE (acceptance criterion)

No specific book may appear in code, tests or config:
- no real titles (English or Hebrew);
- no Simania or Hardcover ids;
- no author names;
- no allow-lists or deny-lists.

`python3 /home/ubuntu/operator/s55-check-diff.py` must exit 0.

**Standing rule:** If the spec conflicts with an existing test, STOP and report. Don't change rules to make a test pass.

Tests never read a real env file or open a DB.

## Change

1. **`scripts/relink.ts`:** export the S71 live-credential resolver as a function, so both scripts use one implementation. It covers the file fallback, the process override, `RELINK_MODE` from process env only, the admin-user refusal and the unreadable-file refusal. `relink.ts` behaviour is unchanged.
2. **`scripts/relink-revert.ts`:** `--apply` uses that resolver, with the same refusals and exit 2. Without `--apply`, revert stays dry, as today.

## Tests (`tests/functions/relink-revert-env.test.ts`)

- **File only:** the credentials only in the env file → applied revert connects with them (stubbed connect).
- **Override:** process env wins.
- **Both absent:** exit 2, no connect.
- **Admin user:** exit 2.
- **Mode from file:** `RELINK_MODE=live` only in the file → exit 2.

All existing tests pass unedited.

## Contract

In the "Relink job" section: revert resolves credentials the same way.

# Acceptance criteria

1. As above.
2. The HARD RULE check exits 0, and all verification commands pass.
