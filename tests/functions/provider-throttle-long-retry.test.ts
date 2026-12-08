import { assertEquals } from "jsr:@std/assert@1";
import { FakeTime } from "jsr:@std/testing@1/time";
import {
  RETRY_WAIT_CALLBACK,
  throttledWikimediaFetch,
} from "../../scripts/lib/provider-throttle.ts";

const WIKIDATA = "https://www.wikidata.org/w/api.php?action=query";

function fakeClock() {
  let current = 0;
  const sleeps: number[] = [];
  return {
    now: () => current,
    sleep: (ms: number) => {
      sleeps.push(ms);
      current += ms;
      return Promise.resolve();
    },
    sleeps,
  };
}

function retryThenOk(retryAfter: string | null): {
  fetch: typeof fetch;
  calls: () => number;
} {
  let calls = 0;
  return {
    fetch: (() => {
      calls++;
      if (calls > 1) return Promise.resolve(new Response("ok"));
      const headers = retryAfter === null
        ? undefined
        : { "Retry-After": retryAfter };
      return Promise.resolve(new Response("", { status: 429, headers }));
    }) as typeof fetch,
    calls: () => calls,
  };
}

Deno.test("default throttle returns Retry-After 120 without sleeping", async () => {
  const clock = fakeClock();
  const plan = retryThenOk("120");
  const limited = throttledWikimediaFetch(plan.fetch, clock.sleep, clock.now);

  assertEquals((await limited(WIKIDATA)).status, 429);
  assertEquals(plan.calls(), 1);
  assertEquals(clock.sleeps, []);
});

Deno.test("extended throttle waits for Retry-After 120 and retries", async () => {
  const clock = fakeClock();
  const plan = retryThenOk("120");
  const retryWaits: number[] = [];
  const limited = throttledWikimediaFetch(
    plan.fetch,
    clock.sleep,
    clock.now,
    { maxRetryAfterS: 600 },
  );

  const init = {
    [RETRY_WAIT_CALLBACK]: (seconds: number) => retryWaits.push(seconds),
  } as unknown as RequestInit;
  assertEquals((await limited(WIKIDATA, init)).status, 200);
  assertEquals(plan.calls(), 2);
  assertEquals(clock.sleeps, [120_000]);
  assertEquals(retryWaits, [120]);
});

Deno.test("extended throttle returns Retry-After above its cap", async () => {
  const clock = fakeClock();
  const plan = retryThenOk("900");
  const limited = throttledWikimediaFetch(
    plan.fetch,
    clock.sleep,
    clock.now,
    { maxRetryAfterS: 600 },
  );

  assertEquals((await limited(WIKIDATA)).status, 429);
  assertEquals(plan.calls(), 1);
  assertEquals(clock.sleeps, []);
});

Deno.test("extended queue timeout permits a request behind a 400 second wait", async () => {
  using time = new FakeTime();
  let calls = 0;
  const limited = throttledWikimediaFetch(
    (() => {
      calls++;
      return Promise.resolve(
        calls === 1
          ? new Response("", { status: 429, headers: { "Retry-After": "400" } })
          : new Response("ok"),
      );
    }) as typeof fetch,
    (ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
    Date.now,
    { maxRetryAfterS: 600, queueTimeoutMs: 15 * 60 * 1000 },
  );

  const first = limited(WIKIDATA);
  let secondSettled = false;
  const second = limited(WIKIDATA).finally(() => {
    secondSettled = true;
  });
  await time.tickAsync(0);
  assertEquals(calls, 1);
  await time.tickAsync(5 * 60 * 1000 + 1);
  assertEquals(secondSettled, false);

  await time.tickAsync(100_000);
  assertEquals((await first).status, 200);
  await time.tickAsync(300);
  assertEquals((await second).status, 200);
  assertEquals(calls, 3);
});

Deno.test("default queue timeout is kept during a 400 second retry wait", async () => {
  using time = new FakeTime();
  let calls = 0;
  const limited = throttledWikimediaFetch(
    (() => {
      calls++;
      return Promise.resolve(
        calls === 1
          ? new Response("", { status: 429, headers: { "Retry-After": "400" } })
          : new Response("ok"),
      );
    }) as typeof fetch,
    (ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
    Date.now,
    { maxRetryAfterS: 600 },
  );

  const first = limited(WIKIDATA);
  const second = limited(WIKIDATA).then(
    () => "ok",
    (error: Error) => error.message,
  );
  await time.tickAsync(0);
  await time.tickAsync(5 * 60 * 1000 + 1);
  assertEquals(await second, "host queue timeout");

  await time.tickAsync(100_000);
  assertEquals((await first).status, 200);
});

for (const retryAfter of [null, "invalid"]) {
  Deno.test(`missing or invalid Retry-After uses 15 seconds: ${retryAfter}`, async () => {
    const clock = fakeClock();
    const plan = retryThenOk(retryAfter);
    const limited = throttledWikimediaFetch(plan.fetch, clock.sleep, clock.now);

    assertEquals((await limited(WIKIDATA)).status, 200);
    assertEquals(plan.calls(), 2);
    assertEquals(clock.sleeps, [15_000]);
  });
}
