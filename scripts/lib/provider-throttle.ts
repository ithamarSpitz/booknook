type Sleep = (ms: number) => Promise<void>;
type Now = () => number;

const realSleep: Sleep = (ms) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

function urlOf(input: RequestInfo | URL): string {
  return String(input instanceof Request ? input.url : input);
}

function isWdqs(input: RequestInfo | URL): boolean {
  return /query\.wikidata\.org/.test(urlOf(input));
}

function isWikimedia(input: RequestInfo | URL): boolean {
  return !isWdqs(input) && /(?:wikidata|wiktionary|wikipedia)\.org/.test(urlOf(input));
}

function isHardcover(input: RequestInfo | URL): boolean {
  return /hardcover\.app/.test(urlOf(input));
}

export const QUEUE_WAIT_CALLBACK = Symbol.for("booknook.queue_wait_callback");
export const RETRY_WAIT_CALLBACK = Symbol.for("booknook.retry_wait_callback");

const MAX_RETRY_AFTER_S = 60;
const QUEUE_TIMEOUT_MS = 5 * 60 * 1000;

export interface HostLimitedFetchOptions {
  maxRetryAfterS?: number;
  queueTimeoutMs?: number;
}

/** Seconds to wait before retrying a 429; Infinity-like (> cap) means give up. */
function retryAfterSeconds(response: Response): number {
  const retryAfter = Number(response.headers.get("retry-after"));
  return retryAfter > 0 ? retryAfter : 15;
}

const pending = new Map<string, number>();

/** Host groups that currently have requests in flight or queued. */
export function pendingHosts(): string[] {
  return [...pending.keys()];
}

function isSimania(input: RequestInfo | URL): boolean {
  return /simania\.co\.il/.test(urlOf(input));
}

function isNli(input: RequestInfo | URL): boolean {
  return /nli\.alma\.exlibrisgroup\.com|nli\.org\.il/.test(urlOf(input));
}

export interface HostGroup {
  matches: (input: RequestInfo | URL) => boolean;
  /** Minimum gap between request starts. */
  spacingMs: number;
  maxRetries: number;
}

export const HOST_GROUPS: Record<
  "wdqs" | "wikimedia" | "hardcover" | "simania" | "nli",
  HostGroup
> = {
  wdqs: { matches: isWdqs, spacingMs: 300, maxRetries: 6 },
  wikimedia: { matches: isWikimedia, spacingMs: 300, maxRetries: 6 },
  hardcover: { matches: isHardcover, spacingMs: 1000, maxRetries: 5 },
  simania: { matches: isSimania, spacingMs: 250, maxRetries: 5 },
  nli: { matches: isNli, spacingMs: 250, maxRetries: 5 },
};

/**
 * One limiter for several host groups: each group has one request in flight
 * and a minimum gap between starts; other URLs pass through untouched.
 */
export function hostLimitedFetch(
  fetchImpl: typeof fetch,
  groups: HostGroup[],
  sleep: Sleep = realSleep,
  now: Now = Date.now,
  options: HostLimitedFetchOptions = {},
): typeof fetch {
  const maxRetryAfterS = options.maxRetryAfterS ?? MAX_RETRY_AFTER_S;
  const queueTimeoutMs = options.queueTimeoutMs ?? QUEUE_TIMEOUT_MS;
  const states = groups.map((group) => ({
    group,
    chain: Promise.resolve() as Promise<void>,
    lastStart: -Infinity,
  }));
  return ((input: RequestInfo | URL, init?: RequestInit) => {
    const state = states.find((s) => s.group.matches(input));
    if (!state) return fetchImpl(input, init);

    const callerSignal = init?.signal ??
      (input instanceof Request ? input.signal : undefined);
    const enqueueTime = now();
    let callerAbortTime: number | null = null;
    let onCallerAbort: (() => void) | undefined;
    if (callerSignal) {
      if (callerSignal.aborted) {
        callerAbortTime = enqueueTime;
      } else {
        onCallerAbort = () => {
          callerAbortTime = now();
        };
        callerSignal.addEventListener("abort", onCallerAbort, { once: true });
      }
    }

    const { spacingMs, maxRetries } = state.group;
    const name = Object.entries(HOST_GROUPS).find(([, g]) =>
      g === state.group
    )?.[0] ?? "custom";
    pending.set(name, (pending.get(name) ?? 0) + 1);
    const settle = () => {
      const n = (pending.get(name) ?? 1) - 1;
      if (n <= 0) pending.delete(name);
      else pending.set(name, n);
    };
    const run = async (): Promise<Response> => {
      let isFirstAttempt = true;
      for (let attempt = 0;; attempt++) {
        const wait = Math.max(0, spacingMs - (now() - state.lastStart));
        if (wait > 0) await sleep(wait);
        state.lastStart = now();
        const dispatchTime = now();

        if (isFirstAttempt) {
          isFirstAttempt = false;
          const queueMs = dispatchTime - enqueueTime;
          const onQueueWait = (init as Record<string | symbol, unknown> | undefined)?.[
            QUEUE_WAIT_CALLBACK
          ] as ((ms: number) => void) | undefined;
          if (onQueueWait) onQueueWait(queueMs);
        }

        const queueMs = dispatchTime - enqueueTime;
        let dispatchController: AbortController | undefined;
        let abortTimer: ReturnType<typeof setTimeout> | undefined;
        let callInit = init;

        if (callerSignal) {
          dispatchController = new AbortController();
          callInit = { ...init, signal: dispatchController.signal };

          const scheduleAbort = (t: number) => {
            const targetAbortTime = t + queueMs;
            const delay = Math.max(0, targetAbortTime - now());
            abortTimer = setTimeout(() => {
              dispatchController?.abort(
                new DOMException("The operation was aborted.", "AbortError"),
              );
            }, delay);
          };

          if (callerAbortTime !== null) {
            scheduleAbort(callerAbortTime);
          } else if (callerSignal.aborted) {
            callerAbortTime = now();
            scheduleAbort(callerAbortTime);
          } else {
            const priorListener = onCallerAbort;
            onCallerAbort = () => {
              callerAbortTime = now();
              scheduleAbort(callerAbortTime);
            };
            if (priorListener) {
              callerSignal.removeEventListener("abort", priorListener);
            }
            callerSignal.addEventListener("abort", onCallerAbort, { once: true });
          }
        }

        try {
          const response = await fetchImpl(input, callInit);
          if (response.status !== 429 || attempt >= maxRetries) return response;
          const seconds = retryAfterSeconds(response);
          if (seconds > maxRetryAfterS) return response;
          const onRetryWait =
            (init as Record<string | symbol, unknown> | undefined)?.[
              RETRY_WAIT_CALLBACK
            ] as ((seconds: number) => void) | undefined;
          if (onRetryWait) onRetryWait(seconds);
          await response.body?.cancel();
          await sleep(seconds * 1000);
        } finally {
          if (abortTimer !== undefined) clearTimeout(abortTimer);
          if (callerSignal && onCallerAbort) {
            callerSignal.removeEventListener("abort", onCallerAbort);
          }
        }
      }
    };
    const prev = state.chain;
    let release!: () => void;
    state.chain = new Promise<void>((resolve) => (release = resolve));
    const gate = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error("host queue timeout"));
        release();
      }, queueTimeoutMs);
      prev.then(() => {
        clearTimeout(timer);
        resolve();
      });
    });
    return gate.then(run).finally(() => {
      if (callerSignal && onCallerAbort) {
        callerSignal.removeEventListener("abort", onCallerAbort);
      }
      release();
      settle();
    });
  }) as typeof fetch;
}

/** Serialize Hardcover requests, 1000 ms apart; retry HTTP 429 up to 5 times. */
export function throttledHardcoverFetch(
  fetchImpl: typeof fetch,
  sleep: Sleep = realSleep,
  now: Now = Date.now,
): typeof fetch {
  return hostLimitedFetch(fetchImpl, [HOST_GROUPS.hardcover], sleep, now);
}

/** Serialize Wikimedia requests, space starts by 300 ms, and retry HTTP 429. */
export function throttledWikimediaFetch(
  fetchImpl: typeof fetch,
  sleep: Sleep = realSleep,
  now: Now = Date.now,
  options: HostLimitedFetchOptions = {},
): typeof fetch {
  return hostLimitedFetch(
    fetchImpl,
    [HOST_GROUPS.wdqs, HOST_GROUPS.wikimedia],
    sleep,
    now,
    options,
  );
}

/** All five host groups behind one limiter (used by the rematch CLI). */
export function throttledProviderFetch(
  fetchImpl: typeof fetch,
  sleep: Sleep = realSleep,
  now: Now = Date.now,
): typeof fetch {
  return hostLimitedFetch(fetchImpl, Object.values(HOST_GROUPS), sleep, now);
}
