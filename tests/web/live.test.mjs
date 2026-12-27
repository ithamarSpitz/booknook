import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createLive, tablesToScopes } from "../../public/js/live.js";

function fake({ closeOnRemove = false } = {}) {
  const channels = [];
  const removed = [];
  const timers = [];
  const client = {
    channel(name) {
      const ch = { name, state: "joined", subs: [], cb: null,
        on(type, opts, fn) { ch.subs.push({ type, opts, fn }); return ch; },
        subscribe(cb) { ch.cb = cb; return ch; } };
      channels.push(ch);
      return ch;
    },
    removeChannel(ch) { removed.push(ch); if (closeOnRemove) ch.cb("CLOSED"); },
  };
  const setTimer = (fn, ms) => { const t = { fn, ms, live: true }; timers.push(t); return t; };
  const clearTimer = (t) => { t.live = false; };
  const fire = () => { const t = timers.filter((x) => x.live).pop(); t.live = false; t.fn(); };
  return { client, channels, removed, timers, setTimer, clearTimer, fire };
}

describe("createLive", () => {
  it("subscribes to the user's tables with filters", () => {
    const f = fake();
    const live = createLive({ client: f.client, getUserId: () => "u1", onChange() {}, setTimer: f.setTimer, clearTimer: f.clearTimer });
    live.start();
    const ch = f.channels[0];
    assert.equal(ch.name, "booknook-live-u1");
    const seen = Object.fromEntries(ch.subs.map((s) => [s.opts.table, s.opts.filter]));
    assert.deepEqual(seen, {
      shelves: "user_id=eq.u1", shelf_books: "user_id=eq.u1", recommendations: "user_id=eq.u1",
      profiles: "id=eq.u1", fix_reports: "user_id=eq.u1", fix_messages: undefined,
    });
    assert.ok(ch.subs.every((s) => s.type === "postgres_changes" && s.opts.event === "*"));
  });

  it("groups events within the debounce into one onChange", () => {
    const f = fake();
    const calls = [];
    const live = createLive({ client: f.client, getUserId: () => "u1", onChange: (t) => calls.push(t), setTimer: f.setTimer, clearTimer: f.clearTimer });
    live.start();
    const on = f.channels[0].subs[0].fn;
    on({ table: "shelves" }); on({ table: "shelf_books" }); on({ table: "shelves" });
    assert.equal(calls.length, 0);
    f.fire();
    assert.equal(calls.length, 1);
    assert.deepEqual([...calls[0]].sort(), ["shelf_books", "shelves"]);
  });

  it("ensure() resubscribes when the channel is closed", () => {
    const f = fake();
    const live = createLive({ client: f.client, getUserId: () => "u1", onChange() {}, setTimer: f.setTimer, clearTimer: f.clearTimer });
    live.start();
    live.ensure();
    assert.equal(f.channels.length, 1);
    f.channels[0].state = "closed";
    live.ensure();
    assert.equal(f.channels.length, 2);
    assert.equal(f.removed[0], f.channels[0]);
  });

  it("CHANNEL_ERROR resubscribes with growing backoff", () => {
    const f = fake();
    const live = createLive({ client: f.client, getUserId: () => "u1", onChange() {}, setTimer: f.setTimer, clearTimer: f.clearTimer });
    live.start();
    f.channels[0].cb("CHANNEL_ERROR");
    assert.equal(f.timers.at(-1).ms, 1000);
    f.fire();
    assert.equal(f.channels.length, 2);
    f.channels[1].cb("TIMED_OUT");
    assert.equal(f.timers.at(-1).ms, 2000);
    f.fire();
    f.channels[2].cb("CLOSED");
    assert.equal(f.timers.at(-1).ms, 4000);
  });

  for (const recovery of ["ensure", "retry"]) {
    it(`ignores synchronous CLOSED during ${recovery} replacement`, () => {
      const f = fake({ closeOnRemove: true });
      const live = createLive({ client: f.client, getUserId: () => "u1", onChange() {}, setTimer: f.setTimer, clearTimer: f.clearTimer });
      live.start();
      f.channels[0].state = "closed";
      if (recovery === "ensure") live.ensure();
      else {
        f.channels[0].cb("CHANNEL_ERROR");
        f.fire();
      }
      assert.equal(f.channels.length, 2);
      assert.deepEqual(f.removed, [f.channels[0]]);
      assert.equal(f.timers.filter((t) => t.live).length, 0);
      f.channels[1].cb("SUBSCRIBED");
      live.ensure();
      assert.equal(f.channels.length, 2);
      f.channels[1].cb("CHANNEL_ERROR");
      assert.equal(f.timers.at(-1).ms, 1000);
      live.stop();
      assert.equal(f.timers.filter((t) => t.live).length, 0);
    });
  }

  it("stop() removes the channel and ignores later errors", () => {
    const f = fake();
    const live = createLive({ client: f.client, getUserId: () => "u1", onChange() {}, setTimer: f.setTimer, clearTimer: f.clearTimer });
    live.start();
    const ch = f.channels[0];
    live.stop();
    assert.deepEqual(f.removed, [ch]);
    ch.cb("CLOSED");
    live.ensure();
    assert.equal(f.channels.length, 1);
  });
});

describe("tablesToScopes", () => {
  it("maps tables to scopes", () => {
    assert.deepEqual(tablesToScopes(new Set(["shelves"])), { library: true, recs: false, fix: false });
    assert.deepEqual(tablesToScopes(new Set(["shelf_books"])), { library: true, recs: true, fix: false });
    assert.deepEqual(tablesToScopes(new Set(["recommendations"])), { library: false, recs: true, fix: false });
    assert.deepEqual(tablesToScopes(new Set(["profiles", "fix_messages"])), { library: true, recs: false, fix: true });
    assert.deepEqual(tablesToScopes(new Set(["fix_reports"])), { library: false, recs: false, fix: true });
  });
});
