---
id: S54-T1
stage: 1
model_class: worker
timeout_minutes: 25
review: true
allow_protected: true
depends_on: []
allowed_paths:
  - docs/contract.md
context:
  - contract
environment: null
verification:
  - npm run check:contract
  - >-
    node -e "const t=require('fs').readFileSync('docs/contract.md','utf8');for(const k of ['**Provider stats (S54).**','**Streaming output and resume (S54).**','**Response cache v2 (S54).**','**Matcher version (S54).**','**Run history (S54).**','**Timing classes (S54).**','**English evidence (S54).**','**Stuck report (S54).**','**Incremental runs (S54).**','**Bench (S54).**','--in-use','has_translator'])if(!t.includes(k))throw new Error(k)"
---

# Goal

Add the S54 rules to `docs/contract.md`, right after **Sound lookup fail-fast (S51)**, with these exact bold names and this content. They apply to the operator scripts only (`rematch:cached`, `measure:links`, new scripts named here). Edge functions and `public/` do not change. No book-specific constants. Spend few tokens.

Background (2026-11-29): a full English pass takes about 7 h (about 14 s per work). A killed or stalled run loses all buffered output. Repeat runs re-ask every provider. Nothing records how long a book has stayed unlinked.

1. **Provider stats (S54).** At the end of every run, `rematch:cached` and `measure:links` print one stderr line `{"providers":{"<group>":{"requests":n,"ms":n,"ok":n,"s4xx":n,"s429":n,"s5xx":n,"errors":n,"cache_hits":n}}}`. The groups are `hardcover`, `wikimedia`, `simania`, `nli` and `other`. `requests` and `ms` count network requests only: wall time from the request being queued (including the throttle wait) to the response headers. `cache_hits` counts answers served from the cache.
2. **Streaming output and resume (S54).** `--out <file>` appends one JSONL line per finished work or edition as soon as it finishes, with an added `"index"` field (its position in the selected list) and `"run_id"`. The file is flushed after every line, so a kill loses at most the works in flight. `--resume <file>` reads an earlier `--out` file of the same mode, takes `run_id` from it, skips the indices that have a final line, and appends to the same file. A line is final unless its reason is a timing class. Stdout keeps today's ordered output and summary. The end-of-run recheck (S50) runs the held works with the same `--concurrency` pool, not one at a time. Its lines replace the first ones, in `--out` as a new line with `"recheck":true`.
3. **Response cache v2 (S54).** The cache is on by default at `<runs dir>/cache`. `--cache-dir <dir>` moves it and `--no-cache` turns it off.
   - **Hardcover:** POST requests to `api.hardcover.app` are cached, keyed by method, URL and body (never headers, so the API key never enters a key or a file). The quota check is never cached.
   - **Body checks:** an answer is stored only if it passes its provider's body check:
     - Simania MCP: JSON-RPC with `result` and no `error`, and `result.isError` not true;
     - Wikidata API and SPARQL: JSON without `error`;
     - NLI SRU: XML with `searchRetrieveResponse` and no `diagnostics`;
     - Wiktionary: 200 JSON or 404;
     - Hardcover: 200 JSON without `errors`.
   - **Expiry and versioning:** a non-empty answer is kept 30 days and an empty one (no results, Wiktionary 404) 7 days. Failures are never stored. Entries carry `"v":2`, and an entry with another version is a miss.
   - **Stats:** the stats count hits, misses, stored and rejected per provider group.
4. **Matcher version (S54).** `matcherVersion()` is the first 12 hex digits of the SHA-256 of the contents of `scripts/rematch-cached.ts`, `scripts/measure-links.ts`, every `scripts/lib/*.ts` and every `supabase/functions/_shared/*.ts`. Files are taken in sorted path order, each prefixed with its repo-relative path with `/` separators, with CRLF normalized to LF. It is the same on Windows and Linux for the same checkout.
5. **Run history (S54).** The runs directory is `--runs-dir <dir>`, else the env var `BOOKNOOK_RUNS_DIR`, else `runs/` at the repo root. `runs/` is gitignored, and paths are built so they work on Windows.
   - `runs.jsonl` gets one line per run: `run_id`, `mode` (`english` / `hebrew` / `measure`), `started_at`, `finished_at`, `matcher_version`, the arguments (no secrets), the summary and the provider stats.
   - `history.jsonl` gets one line per final work or edition result: `run_id`, `run_at`, `mode`, `matcher_version`, `key` (`work_id`, or `simania_id` for `--hebrew`), `result` (`proposal` or the skip reason), `evidence` (English, when known), `timing` (boolean), `rechecked` (boolean), `title` / `author` when known, and for `--hebrew` `has_translator` (the edition's `translator` is non-empty).
   - A dry run writes history. `--from` / `--apply` runs do not change it. Nothing is written to the database.
6. **Timing classes (S54).** `provider_failure` (including `provider: "deadline"`) is a timing class. Its outcome depends on host load, not on the book. History records it with `"timing":true`. It is never counted as fine, as `no_evidence` or as an evidence class. Every other skip reason is a final, deterministic result for the same provider answers and the same matcher version.
7. **English evidence (S54).** In the English pass, a work with no proposal and no provider failure gets `"evidence"` on its skip line, with the same classes as **Evidence classes (S50)**, from the same `decideMissedTranslation` call that **Rematch covers the measurement (S50)** already makes. With that field, a full English pass gives the evidence split without a separate `measure:links --all --sample` run.
8. **Stuck report (S54).** `npm run report:stuck` reads the history only (no network, no database). For each key, it uses the latest result per mode. It prints JSON:
   - counts of unresolved keys by reason and evidence;
   - age buckets (`<1d`, `1-7d`, `7-14d`, `14-30d`, `>30d`) from `first_seen` (the first `run_at` in history with a non-proposal result) and from `last_run`;
   - the number of runs each key stayed unresolved; Hebrew keys split by `has_translator` (an edition without a translator is most likely a Hebrew original with no foreign work, which is a correct `not_found`, not a miss);
   - the top N (`--top`, default 30) longest-stuck keys, with title and author when the history line carries them.
9. **Incremental runs (S54).** `--incremental` selects, before `--offset` / `--limit`, only the works or editions of the mode whose latest history line:
   - is missing;
   - is a timing class;
   - has a different matcher version;
   - or is older than `--max-age-days` (default 30).
   `--in-use` (English only) keeps only works with a non-dismissed `recommendations` row or a `genre_recommendations` row, the same population as `fallbackPopulationRows` in `scripts/lib/prod-db.ts`; it combines with `--incremental`. It prints `{"incremental":{"selected":n,"total":n,"why":{"new":n,"timing":n,"matcher":n,"age":n}}}` to stderr. Without the flag, nothing changes.
10. **Bench (S54).** `npm run bench:rematch -- --limit <n> (default 50)` runs the English dry run twice in-process on the first n works, with one cache:
    - Run 1 may use the network. Run 2 must be served from the cache only: any network request in run 2 is a failure.
    - It prints the wall time, provider stats and cache stats for each run.
    - It exits 1 unless both runs give identical lines for every work whose result is not a timing class.
    - It never accepts `--apply` or `--from`.

Change nothing else.
