# Stock worker runbook

## 1. What it is and why

The Haifa municipal and Tirat Carmel library catalogs accept only Israeli IP
addresses; the Supabase cloud gets 403. The `where-to-get` function therefore
writes a row to `public.stock_requests`, and `scripts/stock-worker.ts`, running
on a VM in Israel, looks the book up and writes the answer to
`public.stock_cache`.

It is the only component that runs outside Supabase. It is outbound only: no
inbound ports, tunnels or VPN.

## 2. Requirements on a fresh Linux VM in Israel

Needed: `git`, Node.js with `npm` and `npx` in `/usr/bin` or `/usr/local/bin`
(a user unit does not see a PATH set by your shell profile, for example by nvm),
and `tmux` for the alternative launch.

```sh
mkdir -p ~/projects
git clone <repository-url> ~/projects/booknook
cd ~/projects/booknook
npm ci
npx supabase login
npx supabase link --project-ref <ref>
```

`<ref>` is the project ref, `PROJECT_REF` in `scripts/lib/operator-session.ts`.

Authentication: `resolveConfig` asks that Supabase CLI login for the service key
each time the worker starts and never stores it. Leave `SUPABASE_URL`,
`SUPABASE_SERVICE_ROLE_KEY` and `BOOKNOOK_ENV_FILE` unset.

## 3. Install

```sh
mkdir -p ~/.config/systemd/user
ln -sf ~/projects/booknook/scripts/stock-worker.service ~/.config/systemd/user/stock-worker.service
systemctl --user daemon-reload
systemctl --user enable --now stock-worker
loginctl enable-linger $USER
```

Lingering keeps the worker running without a login session.

Alternative without systemd (use one of the two, not both). It does not come
back after a reboot, so run it again then:

```sh
tmux new -d -s stock-worker 'cd ~/projects/booknook && while true; do node_modules/.bin/deno run --allow-net --allow-env --allow-read --allow-run=npx scripts/stock-worker.ts; sleep 5; done'
```

## 4. Start, stop, restart, logs

```sh
systemctl --user start stock-worker
systemctl --user stop stock-worker
systemctl --user restart stock-worker
systemctl --user status stock-worker
journalctl --user -u stock-worker -f
```

With tmux: `tmux attach -t stock-worker` shows the log (detach with `Ctrl+B`,
then `D`), and `tmux kill-session -t stock-worker` stops it.

After `git pull`, restart the worker; run `npm ci` first if dependencies changed.

## 5. Deploying a code change

The running process doesn't reload code by itself. To deploy a code change on
the VM:

```sh
cd ~/projects/booknook && git pull --ff-only && systemctl --user restart stock-worker
```

## 6. Verify

1. The catalogs answer from this VM (each must print `200`):

   ```sh
   curl -s -o /dev/null -w "%{http_code}\n" https://haifa.libraries.co.il/
   curl -s -o /dev/null -w "%{http_code}\n" https://tirat-carmel.libraries.co.il/
   ```

2. The log starts with `listening`.
3. In the app, open a book with Haifa in range. In the Supabase SQL editor a row
   appears and soon gets `done_at`:

   ```sql
   select id, source, requested_at, claimed_at, done_at
   from public.stock_requests order by id desc limit 5;
   ```

4. The log has one line per request: time, source, `simania_id`, status, number
   of places and milliseconds. A cached answer (1 hour for the libraries, 6 hours
   for `simania-stores`) makes no request.

## 7. Migration

`supabase/migrations/20261228000200_stock_requests.sql` creates the queue, the
`claim_stock_request()` function and the Realtime publication entry.
`supabase/migrations/20261228000300_store_requests.sql` extends the `source`
check constraint to also allow `simania-stores`. The release `db push` applies
both.

## 8. `simania-stores` source

- **What it does:** For a `simania-stores` request, the worker fetches the
  Simania book page once (`https://simania.co.il/bookdetails.php?item_id=<id>`),
  parses `initialSellers`, and keeps only the curated store accounts that are
  both in stock and active (private sellers are never shown). Each matched
  store is placed at its configured address with `website` set to the Simania
  book page, and written to `stock_cache` under `simstores:<simania_id>`.
- **Why it runs on the VM:** `simania.co.il` returns HTTP 403 to every Supabase
  Edge Function region, so `where-to-get` queues `simania-stores` requests
  instead of fetching Simania directly.
- **Configured stores:** The 5 second-hand bookstores (`neta`, `martef`,
  `moby-dick`, `mishar-hasefer`, `karon`) and their addresses live in
  `supabase/functions/_shared/simania-stores.ts` (`SIMANIA_STORES`).
- **Migration:** `supabase/migrations/20261228000300_store_requests.sql`.
- **How to verify:** Open a book in the app or check `journalctl --user -u stock-worker -f`
  for a `simania-stores` log line, for example:

  ```text
  2026-12-28T10:00:00.000Z simania-stores simania_id=101 status=ok places=1 ms=420
  ```

## 9. Rebuild from scratch if the VM is deleted

Do steps 2 to 6 on any Linux VM in Israel. There is no state on the VM: the queue
and the cache live in Supabase.

## 10. Failure mode

With the worker down or slow, the card shows "לא הצלחנו לבדוק כרגע" for Haifa,
Tirat, and `simania-stores` only. The card is not blocked and the other sources
still render. Requests older than 2 minutes are not looked up later.

## 11. Accuracy

- Lookups read all result pages and up to 25 matching records.
- Copies in these sections are not counted as available:
  - storage, reference and reserved shelf sections;
  - reading room;
  - lost;
  - withdrawn.
- Display (`תצוגה`) copies are lendable: a display-only copy was observed on
  loan.
- Library results are cached for 1 hour.
- Watch the worker log for `unmapped=`: it means a catalog branch is missing from
  `BRANCHES` (`supabase/functions/_shared/haifa-catalog.ts`). The line is
  `<source> simania_id=<id> unmapped=<n> <headings>`.
- Only 15 Haifa branch headings appear in the catalog. The other city libraries
  are not catalogued there.
