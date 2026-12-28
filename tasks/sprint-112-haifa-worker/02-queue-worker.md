---
id: S112-T2
stage: 2
model_class: worker
timeout_minutes: 75
review: true
allow_protected: true
depends_on: [S112-T1]
allowed_paths:
  - supabase/migrations/20261228000200_stock_requests.sql
  - supabase/tests/23_stock_requests.sql
  - supabase/functions/_shared/types.ts
  - supabase/functions/where-to-get/index.ts
  - tests/functions/where-to-get.test.ts
  - scripts/stock-worker.ts
  - scripts/lib/stock-worker.ts
  - scripts/stock-worker.service
  - docs/stock-worker.md
  - tests/functions/stock-worker.test.ts
  - docs/contract.md
context:
  - architecture.functions
  - architecture.data_model
  - architecture.testing
environment: null
verification:
  - npm run check:functions
  - npm run test:functions
  - npm run check:contract
  - python3 /home/ubuntu/operator/s55-check-diff.py
---

# Goal

Fix report b28151b8: the Haifa and Tirat Carmel library catalogs answer only from Israeli IP addresses, and the Supabase cloud gets 403. The operator approved a queue that a worker on our Israeli VM serves. This task adds:
- the request queue;
- the `where-to-get` side, for sources `haifa-libraries` and `tirat-library`;
- the worker. It uses `lookupCatalog` from S112-T1 (`supabase/functions/_shared/haifa-catalog.ts`); read it first.

Operator decisions, quoted:

> - The VM worker opens only an outbound connection to Supabase, like fix-listen, with no inbound ports, tunnels or paid VPN. When a card misses the cache for Haifa/Tirat, the where-to-get function writes a request row. The VM worker gets it over Realtime, runs the 1–2 catalog calls (honest UA, rate limit, plus the existing 6h cache) and writes the result to stock_cache. The client receives the result live.
> - If the worker is down or slow: those rows show "לא הצלחנו לבדוק כרגע", the card is never blocked, and the other sources still render.
> - Minimal: the smallest worker that does the job. Only Haifa + Tirat lookups go through it; everything else stays on Supabase.
> - REPLACEABLE + DOCUMENTED: everything needed to recreate the worker lives in the repo — the script, its launch (a systemd user unit or a documented tmux/restart-loop command), setup steps, and a runbook (docs/stock-worker.md) covering: how it authenticates on a fresh VM, how to start/stop/verify it, the migration, and exactly how to rebuild it from scratch if this VM is deleted. No hidden state on the VM that isn't reproducible from the repo.
> - For the prod key: have stock-worker.ts load config the way fix-listen does, through resolveConfig plus projectKeys from the Supabase CLI login on this VM.

## HARD RULE (acceptance criterion)

No specific book may appear in code, tests or config:
- no real titles;
- no ids;
- no author names;
- no allow-lists or deny-lists.

`python3 /home/ubuntu/operator/s55-check-diff.py` must exit 0. Use made-up titles in tests.

Protected files: you may change `docs/contract.md` and `types.ts` only as described below.

If a test outside `allowed_paths` fails, STOP and report.

**Standing rule:** If the spec conflicts with an existing test, STOP and report. Don't change rules to make a test pass. Every existing `where-to-get` test stays unchanged and passing: no `source`, `evrit` and `goldmund` behave exactly as now. Tests never call the network. Don't run `npm run test:db` or `supabase test db`: the planner runs them post-merge. Don't modify `scripts/fix-listen.ts` or `scripts/lib/fix-listen.ts`. Copy the patterns you need.

## Migration `supabase/migrations/20261228000200_stock_requests.sql`

- `public.stock_requests`:
  - `id bigint generated always as identity primary key`;
  - `key text not null`;
  - `source text not null check (source in ('haifa-libraries','tirat-library'))`;
  - `simania_id bigint not null`;
  - `title text not null`;
  - `author text`;
  - `requested_at timestamptz not null default now()`;
  - `claimed_at timestamptz`;
  - `done_at timestamptz`.
  - Index `(key, requested_at)`.
  - RLS enabled; revoke all from public, anon, authenticated; grant all to service_role, including the identity sequence.
- Add `stock_requests` to the `supabase_realtime` publication, using the same guarded `do $$` pattern as `20261227000500_live_publication.sql`.
- `public.claim_stock_request() returns setof public.stock_requests`:
  - `security definer`, `set search_path = ''`;
  - picks the single oldest row with `done_at is null and requested_at > now() - interval '2 minutes' and (claimed_at is null or claimed_at < now() - interval '1 minute')`, `for update skip locked`;
  - sets `claimed_at = now()` and returns it.
  - Execute is granted to service_role only.
- `supabase/tests/23_stock_requests.sql` (pgTAP):
  - RLS on; authenticated can't select or claim;
  - a claim returns the oldest eligible row once, and a second immediate claim returns nothing;
  - rows older than 2 minutes or already done aren't claimed;
  - the table is in `supabase_realtime`.

## `types.ts` / `docs/contract.md`

- Source union += `"haifa-libraries" | "tirat-library"`. `WhereToGetResponse.status` += `"pending"`.
- Contract: document the queue flow, the TTLs, the rate limiting, the worker (it runs on the operator's VM, outbound only), the `pending` status, and the client's give-up time (S112-T3: about 12 s).

## `where-to-get/index.ts`, sources `haifa-libraries` / `tirat-library`

After the shared auth, id and edition steps:
1. Cache key `haifa:<id>` / `tirat:<id>` in `stock_cache`. A fresh hit (`ok` 6 h, `unknown` 10 min) returns it.
2. Otherwise, if a `stock_requests` row with this key has `done_at is null` and `requested_at > now - 2 min` → return `pending`. That costs no admission and inserts nothing.
3. Otherwise call `acquire_stock_lookup`. If it's rejected → `unknown` (not cached). If it's admitted → insert a request row with key, source, simania_id, title and author, then return `{ source, status: "pending", places: [] }`. A DB failure → `unknown`.
4. Never call the catalogs from the function.
5. Opportunistic cleanup (as for `stock_lookups`): delete requests older than 1 day.

## Worker

`scripts/lib/stock-worker.ts` is pure and injectable; `scripts/stock-worker.ts` is the entry point.

- **Config:** `resolveConfig(Deno.env)` from `scripts/lib/fix-reports.ts`, exactly as `scripts/fix-listen.ts` does. Exit 2 on a config error. Never print the key; use `redact` on every error line.
- **Wake-ups:** a Realtime websocket that joins `realtime:stock-requests` with `postgres_changes` `INSERT` on `public.stock_requests`, using the access token = key. Same URL builder, heartbeat and backoff behaviour as `scripts/lib/fix-listen.ts`. Copy them; don't import its fix-specific join. Also drain on start and every 30 s as a safety net.
- **Drain:** loop `POST /rest/v1/rpc/claim_stock_request` (apikey + Bearer key) until it returns no row. For each row:
  1. run `lookupCatalog(row.source, { title: row.title, author: row.author }, fetch)`;
  2. upsert `stock_cache` with `{ key: row.key, status, places, fetched_at: now }`;
  3. patch the row `done_at = now`.
  - Process one row at a time. Only one drain runs at a time; a wake-up during a drain sets a "run again" flag.
  - Log one line per row: ISO time, source, `simania_id`, status, places count, ms. No title.
- **Usage comment** at the top of `scripts/stock-worker.ts`:

  ```
  deno run --allow-net --allow-env --allow-read --allow-run=npx scripts/stock-worker.ts
  ```

  Keep-alive (tmux on the VM):

  ```
  tmux new -d -s stock-worker 'cd /home/ubuntu/projects/booknook && while true; do node_modules/.bin/deno run --allow-net --allow-env --allow-read --allow-run=npx scripts/stock-worker.ts; sleep 5; done'
  ```

## Launch and runbook

- `scripts/stock-worker.service`: a systemd **user** unit.
  - `WorkingDirectory=%h/projects/booknook`;
  - `ExecStart=` the deno command from the usage comment, using the repo's `node_modules/.bin/deno`;
  - `Restart=always`, `RestartSec=5`;
  - no secrets and no `Environment=` keys (config comes from the CLI login);
  - `WantedBy=default.target`.
- `docs/stock-worker.md`, the runbook. Plain steps, with exact commands:
  1. **What it is and why:** the Haifa and Tirat catalogs accept only Israeli IPs; it's the only component that runs outside Supabase; outbound only.
  2. **Requirements on a fresh Linux VM in Israel:** git clone, `npm ci`, Supabase CLI login (`npx supabase login`) and `npx supabase link --project-ref <ref>`. Explain that `resolveConfig` gets the service key from that login at run time and never stores it.
  3. **Install:** copy or symlink the unit into `~/.config/systemd/user/`, `systemctl --user daemon-reload`, `enable --now`, and `loginctl enable-linger $USER` so it runs without a login session. Give the tmux restart-loop alternative too.
  4. **Start, stop, restart, logs:** `journalctl --user -u stock-worker -f`.
  5. **Verify:**
     - open a book with Haifa in range and see a `stock_requests` row created then done;
     - a log line per request;
     - a catalog check from the VM: `curl -s -o /dev/null -w "%{http_code}" https://haifa.libraries.co.il/` returns 200 from Israel.
  6. **The migration:** `20261228000200_stock_requests.sql`, applied by the release `db push`.
  7. **Rebuild from scratch if the VM is deleted:** steps 2–5 on any Israeli VM. Note there's no state on the VM; the queue and cache live in Supabase.
  8. **Failure mode:** with the worker down, the cards show "לא הצלחנו לבדוק כרגע" for Haifa/Tirat only.

## Tests

- `tests/functions/stock-worker.test.ts`, with a fake socket, fetch and timers:
  - the join message has the right topic and table;
  - an INSERT triggers a drain;
  - the drain claims until empty and writes cache + done for each row;
  - lookup `unknown` is cached as `unknown`;
  - concurrent wake-ups don't run two drains;
  - the 30 s safety drain runs;
  - the key never appears in logged lines.
- `tests/functions/where-to-get.test.ts` (add only):
  - cache hit → no insert and no admission;
  - a recent open request → `pending` with no admission;
  - a miss → admission then insert → `pending`;
  - rejected admission → `unknown` with no insert;
  - a stale request older than 2 min → a new insert;
  - Tirat uses the `tirat:` key;
  - an existing source is unchanged (one representative).

# Acceptance criteria

1. As above. All verification passes, and the HARD RULE check exits 0.
2. `scripts/stock-worker.service` and `docs/stock-worker.md` exist as specified, with no secret in either.
3. **Post-merge, by the planner:**
   - `supabase migration up --local` + `supabase test db` pass;
   - the runbook steps work on this VM;
   - the worker runs against the local stack and fills a request from the real catalogs.
