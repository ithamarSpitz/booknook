// Per-provider request statistics for the operator scripts (S54).
import { HOST_GROUPS, QUEUE_WAIT_CALLBACK } from "./provider-throttle.ts";

export const STAT_GROUPS = [
  "hardcover",
  "wdqs",
  "wikimedia",
  "simania",
  "nli",
  "other",
] as const;
export type StatGroup = (typeof STAT_GROUPS)[number];

export interface GroupStats {
  requests: number;
  ms: number;
  queue_ms: number;
  ok: number;
  s4xx: number;
  s429: number;
  s5xx: number;
  errors: number;
  cache_hits: number;
  stalled: number;
}

export type ProviderStats = Record<StatGroup, GroupStats>;

export function newProviderStats(): ProviderStats {
  const stats = {} as ProviderStats;
  for (const group of STAT_GROUPS) {
    stats[group] = {
      requests: 0,
      ms: 0,
      queue_ms: 0,
      ok: 0,
      s4xx: 0,
      s429: 0,
      s5xx: 0,
      errors: 0,
      cache_hits: 0,
      stalled: 0,
    };
  }
  return stats;
}

export function classifyUrl(input: RequestInfo | URL): StatGroup {
  for (
    const group of Object.keys(HOST_GROUPS) as (keyof typeof HOST_GROUPS)[]
  ) {
    if (HOST_GROUPS[group].matches(input)) return group;
  }
  return "other";
}

/** Count every request that reaches `fetchImpl` (put it over the throttle, under the cache). */
export function statsFetch(
  fetchImpl: typeof fetch,
  stats: ProviderStats,
  now: () => number = Date.now,
): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const group = stats[classifyUrl(input)];
    const start = now();
    group.requests++;
    const patchedInit = Object.assign({}, init, {
      [QUEUE_WAIT_CALLBACK]: (ms: number) => {
        group.queue_ms += ms;
        const outer = (init as Record<string | symbol, unknown> | undefined)?.[
          QUEUE_WAIT_CALLBACK
        ] as ((ms: number) => void) | undefined;
        if (outer) outer(ms);
      },
    });
    try {
      const response = await fetchImpl(input, patchedInit);
      group.ms += now() - start;
      if (response.status === 429) group.s429++;
      if (response.status >= 400 && response.status < 500) group.s4xx++;
      else if (response.status >= 500) group.s5xx++;
      else group.ok++;
      return response;
    } catch (error) {
      group.ms += now() - start;
      group.errors++;
      throw error;
    }
  }) as typeof fetch;
}

/**
 * Put over the cache: counts every call per group, so cache hits are the
 * calls that never reached the network layer (calls - requests).
 */
export function callCountFetch(
  fetchImpl: typeof fetch,
  calls: Record<StatGroup, number>,
): typeof fetch {
  return ((input: RequestInfo | URL, init?: RequestInit) => {
    calls[classifyUrl(input)]++;
    return fetchImpl(input, init);
  }) as typeof fetch;
}

export function newCallCounts(): Record<StatGroup, number> {
  return { hardcover: 0, wdqs: 0, wikimedia: 0, simania: 0, nli: 0, other: 0 };
}

/** Fill `cache_hits` from the call counts. */
export function foldCacheHits(
  stats: ProviderStats,
  calls: Record<StatGroup, number>,
): void {
  for (const group of STAT_GROUPS) {
    stats[group].cache_hits = Math.max(0, calls[group] - stats[group].requests);
  }
}

export const STALL_MS = 60_000;

export interface StallOptions {
  stallMs?: number;
  /** Receives one JSON line per stalled call; default writes to stderr. */
  log?: (line: string) => void;
}

function safeUrl(input: RequestInfo | URL): string {
  try {
    const u = new URL(input instanceof Request ? input.url : String(input));
    return u.origin + u.pathname;
  } catch {
    return "";
  }
}

/** Observe-only: report each call still open after `stallMs`, once. */
export function stallGuardFetch(
  fetchImpl: typeof fetch,
  stats: ProviderStats,
  options: StallOptions = {},
): typeof fetch {
  const stallMs = options.stallMs ?? STALL_MS;
  const log = options.log ?? ((l: string) => console.error(l));
  return ((input: RequestInfo | URL, init?: RequestInit) => {
    const group = classifyUrl(input);
    const url = safeUrl(input);
    const start = Date.now();
    const timer = setTimeout(() => {
      stats[group].stalled++;
      log(JSON.stringify({
        stalled: {
          group,
          url,
          open_s: Math.round((Date.now() - start) / 1000),
        },
      }));
    }, stallMs);
    let result: Promise<Response>;
    try {
      result = Promise.resolve(fetchImpl(input, init));
    } catch (error) {
      clearTimeout(timer);
      throw error;
    }
    return result.finally(() => clearTimeout(timer));
  }) as typeof fetch;
}

export function providersLine(stats: ProviderStats): string {
  return JSON.stringify({ providers: stats });
}

export interface StatsSession {
  stats: ProviderStats;
  calls: Record<StatGroup, number>;
  /** Wrap `base` as cache(count(stats(base))) or stats(base) when no cache is built. */
  wrap(
    base: typeof fetch,
    cache?: (inner: typeof fetch) => typeof fetch,
  ): typeof fetch;
  line(): string;
}

export function statsSession(
  stats: ProviderStats = newProviderStats(),
  now: () => number = Date.now,
  stall: StallOptions = {},
): StatsSession {
  const calls = newCallCounts();
  return {
    stats,
    calls,
    wrap(base, cache) {
      const counted = statsFetch(base, stats, now);
      const outer = cache ? callCountFetch(cache(counted), calls) : counted;
      return stallGuardFetch(outer, stats, stall);
    },
    line() {
      foldCacheHits(stats, calls);
      return providersLine(stats);
    },
  };
}
