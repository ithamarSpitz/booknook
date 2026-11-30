import { assertEquals } from "jsr:@std/assert@1";
import {
  throttledHardcoverFetch,
  throttledWikimediaFetch,
  hostLimitedFetch,
  HOST_GROUPS,
  QUEUE_WAIT_CALLBACK,
} from "../../scripts/lib/provider-throttle.ts";

const HC = "https://api.hardcover.app/v1/graphql";
const WDQS = "https://query.wikidata.org/sparql?query=x";
const WD_API = "https://www.wikidata.org/w/api.php?action=wbsearchentities";
const WIKT = "https://en.wiktionary.org/api/rest_v1/page/definition/test";

function clock() {
  let t = 10_000;
  return {
    now: () => t,
    sleep: (ms: number) => {
      t += ms;
      sleepLog.push(ms);
      return Promise.resolve();
    },
  };
}
let sleepLog: number[] = [];

Deno.test("hardcover calls are at least 1000 ms apart", async () => {
  sleepLog = [];
  const c = clock();
  const starts: number[] = [];
  const f = throttledHardcoverFetch(
    (() => {
      starts.push(c.now());
      return Promise.resolve(new Response("{}"));
    }) as typeof fetch,
    c.sleep,
    c.now,
  );
  await Promise.all([f(HC), f(HC)]);
  assertEquals(starts[1] - starts[0] >= 1000, true);
});

Deno.test("429 waits Retry-After seconds and retries", async () => {
  sleepLog = [];
  const c = clock();
  let calls = 0;
  const f = throttledHardcoverFetch(
    (() => {
      calls++;
      return Promise.resolve(
        calls === 1
          ? new Response("", { status: 429, headers: { "Retry-After": "2" } })
          : new Response("ok"),
      );
    }) as typeof fetch,
    c.sleep,
    c.now,
  );
  const res = await f(HC);
  assertEquals(res.status, 200);
  assertEquals(calls, 2);
  assertEquals(sleepLog.includes(2000), true);
});

Deno.test("six 429s return the last 429 after 5 retries", async () => {
  sleepLog = [];
  const c = clock();
  let calls = 0;
  const f = throttledHardcoverFetch(
    (() => {
      calls++;
      return Promise.resolve(new Response("", { status: 429 }));
    }) as typeof fetch,
    c.sleep,
    c.now,
  );
  const res = await f(HC);
  assertEquals(res.status, 429);
  assertEquals(calls, 6);
  assertEquals(sleepLog.filter((ms) => ms === 15000).length, 5);
});

Deno.test("other URLs are not delayed", async () => {
  sleepLog = [];
  const c = clock();
  const f = throttledHardcoverFetch(
    (() => Promise.resolve(new Response("ok"))) as typeof fetch,
    c.sleep,
    c.now,
  );
  await f("https://example.com/a");
  await f("https://example.com/b");
  assertEquals(sleepLog.length, 0);
});

import { FakeTime } from "jsr:@std/testing@1/time";
import { pendingHosts } from "../../scripts/lib/provider-throttle.ts";

Deno.test("Retry-After above 60 s returns the 429 without sleeping", async () => {
  sleepLog = [];
  const c = clock();
  let calls = 0;
  const f = throttledHardcoverFetch(
    (() => {
      calls++;
      return Promise.resolve(
        new Response("", { status: 429, headers: { "Retry-After": "3600" } }),
      );
    }) as typeof fetch,
    c.sleep,
    c.now,
  );
  const res = await f(HC);
  assertEquals(res.status, 429);
  assertEquals(calls, 1);
  // Only spacing waits (< 15 s, the no-header default) may have happened.
  assertEquals(sleepLog.every((ms) => ms < 15_000), true);
});

Deno.test("Retry-After 30 sleeps 30 s and retries", async () => {
  sleepLog = [];
  const c = clock();
  let calls = 0;
  const f = throttledHardcoverFetch(
    (() => {
      calls++;
      return Promise.resolve(
        calls === 1
          ? new Response("", { status: 429, headers: { "Retry-After": "30" } })
          : new Response("ok"),
      );
    }) as typeof fetch,
    c.sleep,
    c.now,
  );
  assertEquals((await f(HC)).status, 200);
  assertEquals(sleepLog.includes(30_000), true);
});

Deno.test("pendingHosts lists a group while in flight", async () => {
  const c = clock();
  let finish!: () => void;
  const f = throttledHardcoverFetch(
    (() =>
      new Promise<Response>((r) => (finish = () => r(new Response("ok"))))) as typeof fetch,
    c.sleep,
    c.now,
  );
  const p = f(HC);
  assertEquals(pendingHosts(), ["hardcover"]);
  await new Promise((r) => setTimeout(r, 0));
  finish();
  await p;
  await Promise.resolve();
  assertEquals(pendingHosts(), []);
});

Deno.test("queued request times out after 5 minutes; queue keeps moving", async () => {
  using time = new FakeTime();
  let calls = 0;
  const f = throttledHardcoverFetch(
    (() => {
      calls++;
      return calls === 1 ? new Promise<Response>(() => {}) : Promise.resolve(new Response("ok"));
    }) as typeof fetch,
  );
  f(HC);
  const second = f(HC).then(() => "ok", (e: Error) => e.message);
  await time.tickAsync(5 * 60 * 1000 + 1);
  assertEquals(await second, "host queue timeout");
  assertEquals(calls, 1);
  const third = f(HC);
  await time.tickAsync(2000);
  assertEquals((await third).status, 200);
  assertEquals(calls, 2);
});

// === WDQS lane tests ===

Deno.test("a slow WDQS request does not delay a www.wikidata.org request", async () => {
  sleepLog = [];
  const c = clock();
  const starts: { url: string; t: number }[] = [];
  let wdqsFinish!: () => void;
  const f = throttledWikimediaFetch(
    ((input: RequestInfo | URL) => {
      const url = String(input instanceof Request ? input.url : input);
      starts.push({ url, t: c.now() });
      if (url.includes("query.wikidata.org")) {
        return new Promise<Response>((r) => {
          wdqsFinish = () => { c.sleep(5000).then(() => r(new Response("ok"))); };
        });
      }
      return Promise.resolve(new Response("ok"));
    }) as typeof fetch,
    c.sleep,
    c.now,
  );
  const p1 = f(WDQS);
  // Allow the WDQS request to start
  await Promise.resolve();
  await Promise.resolve();
  const p2 = f(WD_API);
  // The api.php request should start without waiting for the WDQS request
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  assertEquals(starts.length, 2, "both requests should have started");
  // wdqs and api.php are in separate lanes, so api.php doesn't wait for wdqs
  wdqsFinish();
  await Promise.all([p1, p2]);
});

Deno.test("two WDQS requests never overlap", async () => {
  sleepLog = [];
  const c = clock();
  const intervals: { start: number; end: number }[] = [];
  const f = throttledWikimediaFetch(
    (() => {
      const start = c.now();
      // Simulate a 100ms fetch
      return c.sleep(100).then(() => {
        intervals.push({ start, end: c.now() });
        return new Response("ok");
      });
    }) as typeof fetch,
    c.sleep,
    c.now,
  );
  await Promise.all([f(WDQS), f(WDQS)]);
  assertEquals(intervals.length, 2);
  // No overlap: second starts after first ends (considering spacing)
  assertEquals(intervals[1].start >= intervals[0].end, true,
    `second start ${intervals[1].start} should be >= first end ${intervals[0].end}`);
});

Deno.test("two www.wikidata.org/wiktionary requests never overlap", async () => {
  sleepLog = [];
  const c = clock();
  const intervals: { start: number; end: number }[] = [];
  let callNum = 0;
  const f = throttledWikimediaFetch(
    (() => {
      const start = c.now();
      return c.sleep(100).then(() => {
        intervals.push({ start, end: c.now() });
        return new Response("ok");
      });
    }) as typeof fetch,
    c.sleep,
    c.now,
  );
  // Mix of wikidata API and wiktionary -- both in the wikimedia lane
  await Promise.all([f(WD_API), f(WIKT)]);
  assertEquals(intervals.length, 2);
  assertEquals(intervals[1].start >= intervals[0].end, true,
    `second start ${intervals[1].start} should be >= first end ${intervals[0].end}`);
});

// === Timeout from dispatch tests ===
// The abort timer inside hostLimitedFetch is a real setTimeout, so these tests
// use the real clock with small durations and wide margins.

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Fake fetch that honors init.signal and takes `netMs` of network time. */
type PlanCall = { netMs: number; dispatchedAt?: number; abortedAt?: number };
function signalAwareFetch(plan: PlanCall[]): typeof fetch {
  let i = 0;
  return ((_input: RequestInfo | URL, init?: RequestInit) => {
    const call = plan[i++];
    call.dispatchedAt = Date.now();
    return new Promise<Response>((resolve, reject) => {
      const signal = init?.signal;
      const fail = () => {
        call.abortedAt = Date.now();
        reject(new DOMException("The operation was aborted.", "AbortError"));
      };
      if (signal?.aborted) return fail();
      const timer = setTimeout(() => {
        signal?.removeEventListener("abort", fail);
        resolve(new Response("ok"));
      }, call.netMs);
      signal?.addEventListener("abort", () => {
        clearTimeout(timer);
        fail();
      }, { once: true });
    });
  }) as typeof fetch;
}

const TEST_GROUP = { matches: () => true, spacingMs: 0, maxRetries: 0 };

Deno.test("caller timeout that fires while queued does not fail a fast request", async () => {
  const plan: PlanCall[] = [{ netMs: 300 }, { netMs: 20 }];
  const f = hostLimitedFetch(signalAwareFetch(plan), [TEST_GROUP]);
  const p1 = f("https://x.test/slow");
  // Caller timeout of 100 ms counted from enqueue: fires while queued behind p1.
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 100);
  try {
    const p2 = f("https://x.test/fast", { signal: ac.signal });
    await wait(150);
    assertEquals(ac.signal.aborted, true);
    assertEquals(plan[1].dispatchedAt, undefined, "still queued when signal fired");
    const [r1, r2] = await Promise.all([p1, p2]);
    assertEquals(r1.status, 200);
    assertEquals(r2.status, 200);
    assertEquals(plan[1].abortedAt, undefined);
  } finally {
    clearTimeout(timer);
  }
});

Deno.test("request is aborted one timeout after dispatch, not after enqueue", async () => {
  const plan: PlanCall[] = [{ netMs: 300 }, { netMs: 5_000 }];
  const f = hostLimitedFetch(signalAwareFetch(plan), [TEST_GROUP]);
  const p1 = f("https://x.test/slow");
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 100);
  try {
    const p2 = f("https://x.test/hang", { signal: ac.signal });
    let error: unknown;
    try {
      await p2;
    } catch (e) {
      error = e;
    }
    await p1;
    assertEquals((error as DOMException).name, "AbortError");
    const { dispatchedAt, abortedAt } = plan[1];
    assertEquals(dispatchedAt !== undefined && abortedAt !== undefined, true);
    const sinceDispatch = abortedAt! - dispatchedAt!;
    // Timeout (100 ms) counted from dispatch: not aborted early, not much later.
    assertEquals(sinceDispatch >= 85, true, `aborted too early: ${sinceDispatch}`);
    assertEquals(sinceDispatch <= 250, true, `aborted too late: ${sinceDispatch}`);
  } finally {
    clearTimeout(timer);
  }
});

Deno.test("timeout firing after dispatch aborts at the signal time plus queue wait", async () => {
  const plan: PlanCall[] = [{ netMs: 200 }, { netMs: 5_000 }];
  const f = hostLimitedFetch(signalAwareFetch(plan), [TEST_GROUP]);
  const p1 = f("https://x.test/slow");
  const ac = new AbortController();
  // 400 ms timeout from enqueue; dispatch happens at ~200 ms, so abort at ~600 ms.
  const timer = setTimeout(() => ac.abort(), 400);
  const enqueued = Date.now();
  try {
    const p2 = f("https://x.test/hang", { signal: ac.signal });
    let error: unknown;
    try {
      await p2;
    } catch (e) {
      error = e;
    }
    await p1;
    assertEquals((error as DOMException).name, "AbortError");
    const sinceDispatch = plan[1].abortedAt! - plan[1].dispatchedAt!;
    assertEquals(sinceDispatch >= 385, true, `aborted too early: ${sinceDispatch}`);
    assertEquals(sinceDispatch <= 550, true, `aborted too late: ${sinceDispatch}`);
    assertEquals(plan[1].abortedAt! - enqueued >= 585, true);
  } finally {
    clearTimeout(timer);
  }
});

// === Queue wait callback test ===

Deno.test("QUEUE_WAIT_CALLBACK reports the queue wait time", async () => {
  sleepLog = [];
  const c = clock();
  let callNum = 0;
  const f = hostLimitedFetch(
    (() => {
      callNum++;
      return c.sleep(100).then(() => new Response("ok"));
    }) as typeof fetch,
    [HOST_GROUPS.hardcover],
    c.sleep,
    c.now,
  );

  const queueWaits: number[] = [];
  const init1 = { [QUEUE_WAIT_CALLBACK]: (ms: number) => queueWaits.push(ms) };
  const init2 = { [QUEUE_WAIT_CALLBACK]: (ms: number) => queueWaits.push(ms) };
  await Promise.all([
    f(HC, init1 as unknown as RequestInit),
    f(HC, init2 as unknown as RequestInit),
  ]);
  assertEquals(queueWaits.length, 2);
  // First request has 0 or minimal queue wait
  assertEquals(queueWaits[0], 0);
  // Second request waited for the first (100ms fetch + spacing)
  assertEquals(queueWaits[1] > 0, true);
});
