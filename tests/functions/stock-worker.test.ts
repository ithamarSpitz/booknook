import { assert, assertEquals } from "jsr:@std/assert@1";
import {
  joinMessage,
  runWorker,
  type SocketLike,
  type StockRequest,
  TOPIC,
  type WorkerDeps,
} from "../../scripts/lib/stock-worker.ts";

const KEY = "synthetic/service key+1";
const NOW = Date.parse("2026-12-28T10:00:00Z");

class FakeSocket implements SocketLike {
  onopen: ((ev?: unknown) => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onclose: ((ev?: unknown) => void) | null = null;
  onerror: ((ev?: unknown) => void) | null = null;
  sent: string[] = [];
  send(data: string) {
    this.sent.push(data);
  }
  close() {}
  insert() {
    this.onmessage?.({
      data: JSON.stringify({
        topic: TOPIC,
        event: "postgres_changes",
        payload: { data: { table: "stock_requests", type: "INSERT" } },
      }),
    });
  }
}

function row(id: number, source: StockRequest["source"] = "haifa-libraries") {
  const prefix = source === "haifa-libraries"
    ? "haifa"
    : source === "tirat-library"
    ? "tirat"
    : "simstores";
  return {
    id,
    key: `${prefix}:${100 + id}`,
    source,
    simania_id: 100 + id,
    title: `כותרת מומצאת ${id}`,
    author: "יוצר בדוי",
  };
}

/** Lets pending promise chains run to completion. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

function harness(overrides: Partial<WorkerDeps> = {}) {
  const queue: StockRequest[] = [];
  const calls: Array<{ method: string; url: URL; body: unknown }> = [];
  const lines: string[] = [];
  const timers = new Map<number, { fn: () => void; ms: number }>();
  const sockets: FakeSocket[] = [];
  const controller = new AbortController();
  let timerId = 0;
  const fetcher =
    (async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input));
      assertEquals(new Headers(init?.headers).get("apikey"), KEY);
      assertEquals(
        new Headers(init?.headers).get("Authorization"),
        `Bearer ${KEY}`,
      );
      calls.push({
        method: String(init?.method),
        url,
        body: JSON.parse(String(init?.body)),
      });
      if (url.pathname.endsWith("/rpc/claim_stock_request")) {
        return Response.json(queue.splice(0, 1));
      }
      return new Response(null, { status: 201 });
    }) as typeof fetch;
  const done = runWorker({
    url: "https://project.example.test",
    key: KEY,
    connect: () => {
      const socket = new FakeSocket();
      sockets.push(socket);
      return socket;
    },
    fetch: fetcher,
    lookup: async () => ({ status: "ok", places: [] }),
    now: () => NOW,
    out: (line) => lines.push(line),
    err: (line) => lines.push(line),
    setTimer: (fn, ms) => {
      timers.set(++timerId, { fn, ms });
      return timerId;
    },
    clearTimer: (handle) => timers.delete(handle as number),
    signal: controller.signal,
    ...overrides,
  });
  const fire = (ms: number) => {
    const found = [...timers].find(([, timer]) => timer.ms === ms);
    assert(found, `no timer of ${ms} ms`);
    timers.delete(found[0]);
    found[1].fn();
  };
  const claims = () =>
    calls.filter((call) => call.url.pathname.endsWith("claim_stock_request"));
  const stop = async () => {
    controller.abort();
    await done;
  };
  return { queue, calls, claims, lines, timers, sockets, fire, stop };
}

Deno.test("stock worker joins the stock_requests inserts", async () => {
  const worker = harness();
  worker.sockets[0].onopen?.();
  const join = JSON.parse(worker.sockets[0].sent[0]);
  assertEquals(join, joinMessage("1", KEY));
  assertEquals(join.topic, "realtime:stock-requests");
  assertEquals(join.payload.config.postgres_changes, [
    { event: "INSERT", schema: "public", table: "stock_requests" },
  ]);
  assertEquals(join.payload.access_token, KEY);
  await settle();
  await worker.stop();
  assertEquals(worker.timers.size, 0);
});

Deno.test("stock worker drains on insert until empty, writing cache and done", async () => {
  const looked: unknown[] = [];
  const worker = harness({
    lookup: async (source, book) => {
      looked.push([source, book]);
      return source === "haifa-libraries"
        ? { status: "ok", places: [] }
        : { status: "unknown", places: [] };
    },
  });
  await settle();
  assertEquals(worker.claims().length, 1);

  worker.queue.push(row(1), row(2, "tirat-library"));
  worker.sockets[0].insert();
  await settle();

  assertEquals(worker.claims().length, 4);
  assertEquals(looked, [
    ["haifa-libraries", { title: "כותרת מומצאת 1", author: "יוצר בדוי" }],
    ["tirat-library", { title: "כותרת מומצאת 2", author: "יוצר בדוי" }],
  ]);
  const writes = worker.calls.filter((call) =>
    !call.url.pathname.endsWith("claim_stock_request")
  );
  assertEquals(
    writes.map((call) => [call.method, call.url.pathname + call.url.search]),
    [
      ["POST", "/rest/v1/stock_cache?on_conflict=key"],
      ["PATCH", "/rest/v1/stock_requests?id=eq.1"],
      ["POST", "/rest/v1/stock_cache?on_conflict=key"],
      ["PATCH", "/rest/v1/stock_requests?id=eq.2"],
    ],
  );
  const at = new Date(NOW).toISOString();
  assertEquals(writes[0].body, {
    key: "haifa:101",
    status: "ok",
    places: [],
    fetched_at: at,
  });
  assertEquals(writes[1].body, { done_at: at });
  assertEquals(writes[2].body, {
    key: "tirat:102",
    status: "unknown",
    places: [],
    fetched_at: at,
  });
  assertEquals(worker.lines, [
    `${at} haifa-libraries simania_id=101 status=ok places=0 ms=0`,
    `${at} tirat-library simania_id=102 status=unknown places=0 ms=0`,
  ]);
  await worker.stop();
});

Deno.test("stock worker never runs two drains at once", async () => {
  let active = 0;
  let most = 0;
  const release: Array<() => void> = [];
  const worker = harness({
    lookup: async () => {
      most = Math.max(most, ++active);
      await new Promise<void>((resolve) => release.push(resolve));
      active--;
      return { status: "ok", places: [] };
    },
  });
  await settle();
  worker.queue.push(row(1), row(2));
  worker.sockets[0].insert();
  await settle();
  worker.sockets[0].insert();
  worker.fire(30_000);
  await settle();
  assertEquals(release.length, 1);
  assertEquals(worker.claims().length, 6);

  release[0]();
  await settle();
  release[1]();
  await settle();
  assertEquals(most, 1);
  // The start-up claim, two rows, the empty claim, then the look of the two
  // wake-ups during lane work and one more.
  assertEquals(worker.claims().length, 6);
  await worker.stop();
});

Deno.test("stock worker drains on start and every 30 seconds", async () => {
  const worker = harness();
  await settle();
  assertEquals(worker.claims().length, 1);
  for (const id of [1, 2]) {
    worker.queue.push(row(id));
    worker.fire(30_000);
    await settle();
  }
  assertEquals(worker.lines.length, 2);
  await worker.stop();
});

Deno.test("stock worker never logs the key", async () => {
  let fails = true;
  const worker = harness({
    fetch: (async () => {
      if (!fails) return new Response(KEY, { status: 500 });
      fails = false;
      throw new Error(`refused ${KEY} ${encodeURIComponent(KEY)}`);
    }) as typeof fetch,
  });
  await settle();
  worker.fire(30_000);
  await settle();
  worker.sockets[0].onerror?.({
    message: `bad url apikey=${encodeURIComponent(KEY)}`,
  });
  worker.fire(1000);
  worker.sockets[1].onmessage?.({
    data: JSON.stringify({
      event: "phx_reply",
      payload: { status: "error", response: { reason: `denied ${KEY}` } },
    }),
  });
  assertEquals(worker.lines.length, 4);
  for (const line of worker.lines) {
    assert(!line.includes(KEY), line);
    assert(!line.includes(encodeURIComponent(KEY)), line);
  }
  await worker.stop();
});

/** A lookup that stays pending until the test releases it. */
function deferredLookups() {
  const started: Array<{ source: string; title: string }> = [];
  const release: Array<() => void> = [];
  const lookup: WorkerDeps["lookup"] = async (source, book) => {
    started.push({ source, title: book.title });
    await new Promise<void>((resolve) => release.push(resolve));
    return { status: "ok", places: [] };
  };
  return { started, release, lookup };
}

function doneIds(calls: Array<{ method: string; url: URL }>) {
  return calls.filter((call) => call.method === "PATCH")
    .map((call) => call.url.searchParams.get("id"));
}

function cacheKeys(calls: Array<{ url: URL; body: unknown }>) {
  return calls.filter((call) => call.url.pathname.endsWith("/stock_cache"))
    .map((call) => (call.body as { key: string }).key);
}

Deno.test("stock worker looks up Tirat while a Haifa lookup is pending", async () => {
  const { started, release, lookup } = deferredLookups();
  const worker = harness({ lookup });
  await settle();
  worker.queue.push(row(1));
  worker.sockets[0].insert();
  await settle();
  assertEquals(started.map((s) => s.source), ["haifa-libraries"]);

  worker.queue.push(row(2, "tirat-library"));
  worker.sockets[0].insert();
  await settle();
  assertEquals(started.map((s) => s.source), [
    "haifa-libraries",
    "tirat-library",
  ]);
  assertEquals(doneIds(worker.calls), []);

  release[1]();
  await settle();
  assertEquals(doneIds(worker.calls), ["eq.2"]);
  release[0]();
  await settle();
  assertEquals(doneIds(worker.calls), ["eq.2", "eq.1"]);
  await worker.stop();
});

Deno.test("stock worker runs one catalog's lookups one after another", async () => {
  const { started, release, lookup } = deferredLookups();
  const worker = harness({ lookup });
  await settle();
  worker.queue.push(row(1), row(2));
  worker.sockets[0].insert();
  await settle();
  assertEquals(started.map((s) => s.title), [row(1).title]);

  release[0]();
  await settle();
  assertEquals(started.map((s) => s.title), [row(1).title, row(2).title]);
  release[1]();
  await settle();
  assertEquals(cacheKeys(worker.calls), [row(1).key, row(2).key]);
  assertEquals(doneIds(worker.calls), ["eq.1", "eq.2"]);
  await worker.stop();
});

Deno.test("stock worker claims during lane work with a single loop", async () => {
  const queue: StockRequest[] = [row(1)];
  const done: string[] = [];
  const answers: Array<() => void> = [];
  let claiming = 0;
  let most = 0;
  let hold = false;
  const { started, release, lookup } = deferredLookups();
  const worker = harness({
    lookup,
    fetch: (async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/rpc/claim_stock_request")) {
        most = Math.max(most, ++claiming);
        if (hold) await new Promise<void>((resolve) => answers.push(resolve));
        claiming--;
        return Response.json(queue.splice(0, 1));
      }
      if (init?.method === "PATCH") done.push(url.searchParams.get("id")!);
      return new Response(null, { status: 201 });
    }) as typeof fetch,
  });
  await settle();
  assertEquals(started.length, 1);

  hold = true;
  queue.push(row(2), row(3, "tirat-library"));
  worker.sockets[0].insert();
  worker.sockets[0].insert();
  worker.fire(30_000);
  await settle();
  assertEquals(answers.length, 1);

  hold = false;
  answers[0]();
  await settle();
  assertEquals(most, 1);
  assertEquals(started.length, 2);
  release[0]();
  await settle();
  release[1]();
  release[2]();
  await settle();
  assertEquals(done.sort(), ["eq.1", "eq.2", "eq.3"]);
  await worker.stop();
});

Deno.test("stock worker looks up a row once when it is claimed again", async () => {
  const { started, release, lookup } = deferredLookups();
  const worker = harness({ lookup });
  await settle();
  // Row 1 comes back while running, row 2 while queued behind it.
  worker.queue.push(row(1), row(2), row(2), row(1));
  worker.sockets[0].insert();
  await settle();
  release[0]();
  await settle();
  release[1]();
  await settle();
  assertEquals(started.map((s) => s.title), [row(1).title, row(2).title]);
  assertEquals(cacheKeys(worker.calls), [row(1).key, row(2).key]);
  assertEquals(doneIds(worker.calls), ["eq.1", "eq.2"]);
  await worker.stop();
});

Deno.test("stock worker dispatches simania-stores to store lookup and writes cache + done", async () => {
  const catalogCalls: unknown[] = [];
  const storeCalls: number[] = [];
  const place = {
    id: "neta",
    code: "NETA",
    name: "חנות לדוגמה",
    type: "store" as const,
    address: "רחוב לדוגמה 5, חיפה",
    phone: "050-0000000",
    website: "https://simania.co.il/bookdetails.php?item_id=101",
    lat: 32.81,
    lng: 34.97,
  };
  const worker = harness({
    lookup: async (source, book) => {
      catalogCalls.push([source, book]);
      return { status: "ok", places: [] };
    },
    lookupStores: async (simaniaId) => {
      storeCalls.push(simaniaId);
      return { status: "ok", places: [place] };
    },
  });
  await settle();
  worker.queue.push(row(1, "simania-stores"));
  worker.sockets[0].insert();
  await settle();

  assertEquals(catalogCalls, []);
  assertEquals(storeCalls, [101]);
  const writes = worker.calls.filter((call) =>
    !call.url.pathname.endsWith("claim_stock_request")
  );
  const at = new Date(NOW).toISOString();
  assertEquals(writes.length, 2);
  assertEquals(writes[0].body, {
    key: "simstores:101",
    status: "ok",
    places: [place],
    fetched_at: at,
  });
  assertEquals(writes[1].body, { done_at: at });
  assertEquals(worker.lines, [
    `${at} simania-stores simania_id=101 status=ok places=1 ms=0`,
  ]);
  await worker.stop();
});

Deno.test("stock worker runs simania-stores and haifa-libraries in separate lanes", async () => {
  const { started, release, lookup } = deferredLookups();
  const storeRelease: Array<() => void> = [];
  const storeStarted: number[] = [];
  const worker = harness({
    lookup,
    lookupStores: async (simaniaId) => {
      storeStarted.push(simaniaId);
      await new Promise<void>((resolve) => storeRelease.push(resolve));
      return { status: "ok", places: [] };
    },
  });
  await settle();
  worker.queue.push(row(1, "haifa-libraries"));
  worker.sockets[0].insert();
  await settle();
  assertEquals(started.map((s) => s.source), ["haifa-libraries"]);

  worker.queue.push(row(2, "simania-stores"));
  worker.sockets[0].insert();
  await settle();
  assertEquals(storeStarted, [102]);
  assertEquals(doneIds(worker.calls), []);

  storeRelease[0]();
  await settle();
  assertEquals(doneIds(worker.calls), ["eq.2"]);
  release[0]();
  await settle();
  assertEquals(doneIds(worker.calls), ["eq.2", "eq.1"]);
  await worker.stop();
});

Deno.test("stock worker caches unknown when store lookup throws", async () => {
  const worker = harness({
    lookupStores: async () => {
      throw new Error("Simania seller lookup failed: 403");
    },
  });
  await settle();
  worker.queue.push(row(1, "simania-stores"));
  worker.sockets[0].insert();
  await settle();

  const at = new Date(NOW).toISOString();
  const cacheWrite = worker.calls.find((call) =>
    call.url.pathname.endsWith("/stock_cache")
  );
  assertEquals(cacheWrite?.body, {
    key: "simstores:101",
    status: "unknown",
    places: [],
    fetched_at: at,
  });
  assertEquals(doneIds(worker.calls), ["eq.1"]);
  await worker.stop();
});

Deno.test("stock worker logs unmapped headings once and never caches them", async () => {
  const errors: string[] = [];
  const worker = harness({
    lookup: async () => ({
      status: "ok",
      places: [],
      unmapped: ["סניף בדוי"],
    }),
    err: (line) => errors.push(line),
  });
  await settle();
  worker.queue.push(row(1));
  worker.sockets[0].insert();
  await settle();

  assertEquals(errors, [
    "haifa-libraries simania_id=101 unmapped=1 סניף בדוי",
  ]);
  const cacheWrite = worker.calls.find((call) =>
    call.url.pathname.endsWith("/stock_cache")
  );
  assertEquals(cacheWrite?.body, {
    key: "haifa:101",
    status: "ok",
    places: [],
    fetched_at: new Date(NOW).toISOString(),
  });
  await worker.stop();
});

Deno.test("stock worker writes no extra line without unmapped headings", async () => {
  for (const extra of [{}, { unmapped: [] }]) {
    const errors: string[] = [];
    const worker = harness({
      lookup: async () => ({ status: "ok", places: [], ...extra }),
      err: (line) => errors.push(line),
    });
    await settle();
    worker.queue.push(row(1));
    worker.sockets[0].insert();
    await settle();

    assertEquals(doneIds(worker.calls), ["eq.1"]);
    assertEquals(errors, []);
    await worker.stop();
  }
});
