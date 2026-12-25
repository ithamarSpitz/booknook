---
id: S91-T1
stage: 1
model_class: worker
timeout_minutes: 35
review: true
allow_protected: false
depends_on: []
allowed_paths:
  - scripts/lib/fix-reports.ts
  - scripts/fix-reports.ts
  - tests/functions/fix-reports-cli-keys.test.ts
context:
  - architecture.testing
environment: null
verification:
  - npm run check:functions
  - npm run test:functions
  - python3 /home/ubuntu/operator/s55-check-diff.py
---

# Goal

The S90 operator CLI fails on prod:

```
BOOKNOOK_ENV_FILE=~/projects/book-discovery-plan/.env.local deno run … scripts/fix-reports.ts list
→ "SUPABASE_URL is missing"
```

That env file has no Supabase URL or service key under any name. The repo already has a sanctioned way for operator scripts to get them: `scripts/lib/operator-session.ts` `projectKeys()`. It runs `npx supabase projects api-keys --project-ref <ref> -o json` and returns `{ url, anonKey, serviceKey }`, with no values in its errors. `scripts/refresh-all.ts` uses it.

Operator request (2026-12-25), quoted: "Make it read that file's names, never printing values, and confirm `list` works read-only against prod."

## HARD RULE (acceptance criterion)

No specific book may appear in code, tests or config:
- no real titles;
- no ids;
- no author names;
- no allow-lists or deny-lists.

`python3 /home/ubuntu/operator/s55-check-diff.py` must exit 0.

**Standing rule:** If the spec conflicts with an existing test, STOP and report. Don't change rules to make a test pass.

Tests never run `npx`, Supabase or any network; inject the key source.

## Change

1. **`scripts/lib/fix-reports.ts`:** keep `loadConfig` exactly as it is. The existing test expects its synchronous "SUPABASE_SERVICE_ROLE_KEY is missing" when only the URL is set.
   Add:
   ```ts
   export async function resolveConfig(
     env: EnvSource = Deno.env,
     deps: { readFile?: …; projectKeys?: () => Promise<{ url: string; serviceKey: string }> } = {},
   ): Promise<{ url: string; key: string }>
   ```
   Order of resolution:
   - **(a)** If `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` are both set in env, or both in the `BOOKNOOK_ENV_FILE` file, return `loadConfig(...)`'s result.
   - **(b)** If **both** are absent from env and file, call `deps.projectKeys` (default: `projectKeys` from `./operator-session.ts`) and return `{ url, key: serviceKey }`.
   - **(c)** Otherwise (exactly one set), behave like `loadConfig`: throw its message.
   - Errors from `projectKeys` are re-thrown with their own message, which never contains a key. Still pass them through `redact`.
2. **`scripts/fix-reports.ts`:**
   - `main` uses `await resolveConfig(io.env, { projectKeys: io.projectKeys })`;
   - `io.projectKeys` is optional, defaulting to the real one;
   - update the header usage text: the key comes from env, the file, or the Supabase CLI login.
   - Nothing else changes.

## Tests (`tests/functions/fix-reports-cli-keys.test.ts`)

1. Env has both values → `projectKeys` isn't called.
2. Env empty, and the file has only other names (e.g. `HARDCOVER_API_KEY`, `TORIMITOR_DB_PASSWORD`) → the `projectKeys` fake is called once, and its url and key are used.
3. Only `SUPABASE_URL` set → throws "SUPABASE_SERVICE_ROLE_KEY is missing", and `projectKeys` isn't called.
4. `projectKeys` throws → `main` exits 2. Captured stdout and stderr don't contain the fake key.
5. `main(["list"])` with the fake `projectKeys` and a fake fetch → the GET goes to `<url>/rest/v1/fix_reports…`, and the key appears only in headers.
6. All existing tests, including `fix-reports-cli.test.ts`, pass unedited.

# Acceptance criteria

1. As above.
2. The HARD RULE check exits 0, and all verification commands pass.
3. **Post-merge, by the planner:** a read-only `list` against prod using the CLI-login key path.
