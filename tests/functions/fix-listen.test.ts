import { assert, assertEquals } from "jsr:@std/assert@1.0.14";
import {
  formatChange,
  joinMessage,
  listen,
  realtimeUrl,
  type SocketLike,
} from "../../scripts/lib/fix-listen.ts";

const KEY = "fake-service-key-0123456789";
const captured: string[] = [];

class FakeSocket implements SocketLike {
  onopen: SocketLike["onopen"] = null;
  onmessage: SocketLike["onmessage"] = null;
  onclose: SocketLike["onclose"] = null;
  onerror: SocketLike["onerror"] = null;
  sent: Record<string, unknown>[] = [];
  closed = false;
  send(d: string) {
    this.sent.push(JSON.parse(d));
  }
  close() {
    this.closed = true;
  }
  recv(m: unknown) {
    this.onmessage?.({ data: JSON.stringify(m) });
  }
}

function harness() {
  const sockets: FakeSocket[] = [];
  const out: string[] = [];
  const err: string[] = [];
  const timers = new Map<number, { fn: () => void; at: number }>();
  let now = 0;
  let id = 0;
  const ac = new AbortController();
  const done = listen({
    url: realtimeUrl("https://x.example", KEY),
    key: KEY,
    connect: () => {
      const s = new FakeSocket();
      sockets.push(s);
      return s;
    },
    out: (l) => (out.push(l), captured.push(l)),
    err: (l) => (err.push(l), captured.push(l)),
    setTimer: (fn, ms) => {
      timers.set(++id, { fn, at: now + ms });
      return id;
    },
    clearTimer: (h) => void timers.delete(h as number),
    signal: ac.signal,
  });
  const advance = (ms: number) => {
    now += ms;
    for (const [k, t] of [...timers]) {
      if (t.at <= now && timers.has(k)) {
        timers.delete(k);
        t.fn();
      }
    }
  };
  return { sockets, out, err, advance, ac, done, timers };
}

Deno.test("realtimeUrl and joinMessage", () => {
  assertEquals(
    realtimeUrl("https://a.example/", "k"),
    "wss://a.example/realtime/v1/websocket?apikey=k&vsn=1.0.0",
  );
  assertEquals(
    realtimeUrl("http://127.0.0.1:54321", "k"),
    "ws://127.0.0.1:54321/realtime/v1/websocket?apikey=k&vsn=1.0.0",
  );
  const j = joinMessage("1", "k");
  assertEquals(j.event, "phx_join");
  assertEquals(j.topic, "realtime:fix-reports");
  assertEquals(j.payload.config.postgres_changes.length, 3);
  assertEquals(j.payload.access_token, "k");
});

Deno.test("formatChange", () => {
  const upd = formatChange({
    data: {
      schema: "public",
      table: "fix_reports",
      type: "UPDATE",
      commit_timestamp: "2026-12-27T10:00:00Z",
      record: {
        id: "r1",
        status: "done",
        kind: "bug",
        title: "SECRET-TITLE",
        user_id: "u-123",
      },
    },
  });
  assertEquals(
    upd,
    "2026-12-27T10:00:00.000Z fix_reports UPDATE report=r1 status=done author=- kind=bug",
  );
  const ins = formatChange({
    data: {
      schema: "public",
      table: "fix_messages",
      type: "INSERT",
      commit_timestamp: "2026-12-27T10:01:00Z",
      record: {
        id: "m1",
        report_id: "r1",
        author: "user",
        kind: "message",
        body: "SECRET-BODY",
        image_path: "u-123/pic.png",
      },
    },
  })!;
  assertEquals(
    ins,
    "2026-12-27T10:01:00.000Z fix_messages INSERT report=r1 status=- author=user kind=message",
  );
  for (const s of ["SECRET", "u-123", "pic.png"]) {
    assert(!ins.includes(s) && !upd!.includes(s));
  }
  assertEquals(formatChange({ data: { table: "other", type: "INSERT" } }), null);
  assertEquals(formatChange({}), null);
});

Deno.test("join then heartbeat after 25s", () => {
  const h = harness();
  h.sockets[0].onopen!();
  assertEquals(h.sockets[0].sent[0].event, "phx_join");
  h.advance(24_999);
  assertEquals(h.sockets[0].sent.length, 1);
  h.advance(1);
  assertEquals(h.sockets[0].sent[1].topic, "phoenix");
  assertEquals(h.sockets[0].sent[1].event, "heartbeat");
  h.ac.abort();
});

Deno.test("reconnect with backoff and reset", () => {
  const h = harness();
  h.sockets[0].onclose!();
  assertEquals(h.err.length, 1);
  assert(h.err[0].startsWith("reconnecting in 1s"));
  h.advance(999);
  assertEquals(h.sockets.length, 1);
  h.advance(1);
  assertEquals(h.sockets.length, 2);
  h.sockets[1].onclose!();
  assert(h.err[1].startsWith("reconnecting in 2s"));
  h.advance(1999);
  assertEquals(h.sockets.length, 2);
  h.advance(1);
  assertEquals(h.sockets.length, 3);
  h.sockets[2].onopen!();
  h.sockets[2].recv({
    topic: "realtime:fix-reports",
    event: "phx_reply",
    payload: { status: "ok" },
  });
  h.sockets[2].onclose!();
  assert(h.err[2].startsWith("reconnecting in 1s"));
  h.ac.abort();
});

Deno.test("backoff caps at 60s; channel error reconnects", () => {
  const h = harness();
  for (let i = 0; i < 9; i++) {
    h.sockets[i].onclose!();
    h.advance(60_000);
  }
  assert(h.err[8].startsWith("reconnecting in 60s"));
  h.sockets[9].recv({ topic: "realtime:fix-reports", event: "phx_error", payload: {} });
  assertEquals(h.err.length, 10);
  h.ac.abort();
});

Deno.test("join error reply reconnects", () => {
  const h = harness();
  h.sockets[0].onopen!();
  h.sockets[0].recv({
    topic: "realtime:fix-reports",
    event: "phx_reply",
    payload: { status: "error", response: { reason: `bad ${KEY}` } },
  });
  assertEquals(h.err.length, 1);
  assert(!h.err[0].includes(KEY));
  h.advance(1000);
  assertEquals(h.sockets.length, 2);
  h.ac.abort();
});

Deno.test("change events print one line", () => {
  const h = harness();
  h.sockets[0].recv({
    topic: "realtime:fix-reports",
    event: "postgres_changes",
    payload: {
      data: {
        schema: "public",
        table: "fix_reports",
        type: "INSERT",
        commit_timestamp: "2026-12-27T10:00:00Z",
        record: { id: "r9", status: "new", kind: "bug" },
      },
    },
  });
  assertEquals(h.out.length, 1);
  h.ac.abort();
});

Deno.test("socket error with key in message is redacted", () => {
  const h = harness();
  h.sockets[0].onerror!({ message: `failed wss://x?apikey=${KEY}` });
  assertEquals(h.err.length, 1);
  assert(!h.err[0].includes(KEY));
  h.advance(1000);
  assertEquals(h.sockets.length, 2);
  h.ac.abort();
});

Deno.test("abort closes socket and stops reconnects", async () => {
  const h = harness();
  h.sockets[0].onopen!();
  h.ac.abort();
  await h.done;
  assert(h.sockets[0].closed);
  h.advance(120_000);
  assertEquals(h.sockets.length, 1);
  assertEquals(h.timers.size, 0);
});

Deno.test("captured output never contains the key", () => {
  for (const l of captured) assert(!l.includes(KEY));
});
