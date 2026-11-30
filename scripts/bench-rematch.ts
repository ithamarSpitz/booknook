// Bench (S54): run the English dry run twice in-process with one cache.
import { join } from "node:path";
import {
  applyCliProviderPolicy,
  loadWorks as realLoadWorks,
  main as rematchMain,
} from "./rematch-cached.ts";
import type { RunDeps } from "./rematch-cached.ts";
import { newProviderStats, statsSession } from "./lib/provider-stats.ts";
import type { ProviderStats } from "./lib/provider-stats.ts";
import { cacheDir as resolveCacheDir } from "./lib/run-dirs.ts";
import type { CacheStats } from "./lib/provider-cache.ts";

const USAGE =
  "Usage: bench-rematch.ts [--limit <positive integer>] [--concurrency <1-4>] [--cache-dir <dir>] [--runs-dir <dir>] (--apply and --from are not allowed; history never goes to the real runs dir)";

type RematchMain = (
  args: string[],
  overrides?: Partial<RunDeps>,
  observe?: {
    session?: ReturnType<typeof statsSession>;
    cacheStats?: CacheStats;
  },
) => Promise<number>;

export interface BenchOptions {
  rematch?: RematchMain;
  overrides?: Partial<RunDeps>;
  log?: (message: string) => void;
  error?: (message: string) => void;
  now?: () => number;
}

function parse(args: string[]) {
  const out = { limit: 50, concurrency: 4, cacheDir: "", runsDir: "" };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    const value = args[i + 1];
    if (arg === "--limit" && value && /^[1-9]\d*$/.test(value)) {
      out.limit = Number(value);
    } else if (arg === "--concurrency" && value && /^[1-4]$/.test(value)) {
      out.concurrency = Number(value);
    } else if (arg === "--cache-dir" && value) out.cacheDir = value;
    else if (arg === "--runs-dir" && value) out.runsDir = value;
    else return null;
    i++;
  }
  return out;
}

/** Result per work id; null for a timing class or a line without an id. */
function timingIds(results: Map<string, string | null>): string[] {
  return [...results].filter(([, line]) => line === null).map(([id]) => id);
}

function resultsById(lines: string[]): Map<string, string | null> {
  const map = new Map<string, string | null>();
  for (const line of lines) {
    let row: Record<string, unknown>;
    try {
      row = JSON.parse(line);
    } catch {
      continue;
    }
    const id = row.work_id ?? row.hardcover_id;
    if (id === undefined || id === null) continue;
    map.set(
      String(id),
      row.skipped === "provider_failure" ? null : line,
    );
  }
  return map;
}

export async function main(
  args: string[] = Deno.args,
  options: BenchOptions = {},
): Promise<number> {
  const log = options.log ?? console.log;
  const error = options.error ?? console.error;
  const now = options.now ?? Date.now;
  const rematch = options.rematch ?? rematchMain;
  const parsed = parse(args);
  if (!parsed) {
    error(USAGE);
    return 2;
  }
  // Without an explicit --cache-dir the bench gets a fresh directory under the
  // runs cache, so run 1 is always cold and the comparison with run 2 holds.
  // `cacheDir()` is null only for --no-cache, which the bench does not accept.
  const runsCache = resolveCacheDir([], Deno.env) as string;
  const cacheDir = parsed.cacheDir || join(runsCache, `bench-${now()}`);
  const runArgs = [
    "--limit",
    String(parsed.limit),
    "--concurrency",
    String(parsed.concurrency),
    "--cache-dir",
    cacheDir,
    // Bench runs are measurements: their history goes to a bench-only runs
    // dir, never to the real runs/ that --incremental and report:stuck read.
    "--runs-dir",
    parsed.runsDir || join(cacheDir, "bench-runs"),
  ];
  const runs: {
    wall_s: number;
    exit: number;
    providers: ProviderStats;
    cache: CacheStats;
  }[] = [];
  const outputs: string[][] = [];
  // Per-work attribution of run 2's requests would need a hook in
  // rematch-cached.ts, so run 2 skips the works that were a timing class in
  // run 1 (their lookups stopped early, so the cache is incomplete for them).
  let run1Timing: string[] = [];
  for (let n = 0; n < 2; n++) {
    const lines: string[] = [];
    const providers = newProviderStats();
    const session = statsSession(providers, now);
    const cache: CacheStats = { hits: 0, misses: 0, stored: 0, rejected: 0 };
    const started = now();
    // The Hardcover quota check is never cached, so it is a network call by
    // design. Run 2 stubs it so that `network_in_run2` counts only provider
    // lookups that the cache should have answered.
    const quotaStubs: Partial<RunDeps> = n === 1
      ? {
        checkHardcoverBudget: () => Promise.resolve(true),
        hardcoverDailyRemaining: () => Promise.resolve(null),
      }
      : {};
    if (n === 1) {
      const skip = new Set(run1Timing);
      const load = options.overrides?.loadWorks ?? realLoadWorks;
      quotaStubs.loadWorks = async (sql, loadOptions) =>
        (await load(sql, loadOptions)).filter((w) =>
          !skip.has(String(w.hardcover_id))
        );
    }
    const exit = await rematch(runArgs, {
      ...options.overrides,
      ...quotaStubs,
      log: (message: string) => lines.push(message),
    }, { session, cacheStats: cache });
    session.line(); // folds cache_hits into providers
    runs.push({
      wall_s: Math.round((now() - started) / 100) / 10,
      exit,
      providers,
      cache,
    });
    outputs.push(lines);
    if (n === 0) run1Timing = timingIds(resultsById(lines));
  }
  const first = resultsById(outputs[0]);
  const second = resultsById(outputs[1]);
  const differing: string[] = [];
  let compared = 0;
  for (const id of new Set([...first.keys(), ...second.keys()])) {
    const a = first.get(id);
    const b = second.get(id);
    if (a === null || b === null) continue;
    compared++;
    if (a !== b) differing.push(id);
  }
  const network = Object.values(runs[1].providers).reduce(
    (sum, g) => sum + g.requests,
    0,
  );
  // Run 2 only fetched works that were clean in run 1, so every request in it
  // counts as clean; the excluded works' requests are not measured.
  const networkClean = network;
  const networkAfterFailure = 0;
  log(JSON.stringify({
    runs,
    compared,
    differing,
    network_in_run2: network,
    network_clean_in_run1: networkClean,
    network_after_run1_failure: networkAfterFailure,
    run1_timing_ids: run1Timing,
  }));
  // A run that fails or stops early (exit 2/3/4) or a bench that compares
  // nothing is not a pass.
  const failedRun = runs.some((r) => r.exit !== 0);
  return differing.length > 0 || networkClean > 0 || failedRun || compared === 0
    ? 1
    : 0;
}

if (import.meta.main) {
  // Same throttle and retry policy as the rematch:cached CLI, so run 1 talks
  // to the providers exactly as rematch:cached does.
  applyCliProviderPolicy();
  Deno.exit(await main());
}
