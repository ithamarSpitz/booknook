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
  return {
    id,
    key: `${source === "haifa-libraries" ? "haifa" : "tirat"}:${100 + id}`,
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
  assertEquals(worker.claims().length, 2);

  release[0]();
  await settle();
  release[1]();
  await settle();
  assertEquals(most, 1);
  // The start-up claim, two rows, the empty claim and one more look.
  assertEquals(worker.claims().length, 5);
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
