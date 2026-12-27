import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createLive } from "../../public/js/live.js";

const ALL = ["fix_messages", "fix_reports", "profiles", "recommendations", "shelf_books", "shelves"];

function setup() {
  const channels = [];
  const timers = [];
  const calls = [];
  const client = {
    channel(name) {
      const ch = { name, state: "joined", cb: null, handlers: [],
        on(t, o, fn) { ch.handlers.push(fn); return ch; },
        subscribe(cb) { ch.cb = cb; return ch; } };
      channels.push(ch);
      return ch;
    },
    removeChannel() {},
  };
  const setTimer = (fn, ms) => { const t = { fn, ms, live: true }; timers.push(t); return t; };
  const clearTimer = (t) => { t.live = false; };
  const fire = () => { const t = timers.filter((x) => x.live).pop(); t.live = false; t.fn(); };
  const live = createLive({ client, getUserId: () => "u1", onChange: (t) => calls.push(t), setTimer, clearTimer });
  live.start();
  return { live, channels, calls, fire, timers };
}

describe("live catch-up", () => {
  it("first SUBSCRIBED does not trigger onChange", () => {
    const s = setup();
    s.channels[0].cb("SUBSCRIBED");
    assert.equal(s.timers.filter((t) => t.live).length, 0);
    assert.equal(s.calls.length, 0);
  });

  it("rejoin of the same channel after a drop triggers one catch-up", () => {
    const s = setup();
    const ch = s.channels[0];
    ch.cb("SUBSCRIBED");
    ch.cb("CHANNEL_ERROR");
    ch.cb("SUBSCRIBED");
    s.fire();
    assert.equal(s.calls.length, 1);
    assert.deepEqual([...s.calls[0]].sort(), ALL);
  });

  it("ensure() after closed: new channel SUBSCRIBED triggers catch-up", () => {
    const s = setup();
    s.channels[0].cb("SUBSCRIBED");
    s.channels[0].state = "closed";
    s.live.ensure();
    assert.equal(s.channels.length, 2);
    s.channels[1].cb("SUBSCRIBED");
    s.fire();
    assert.equal(s.calls.length, 1);
    assert.deepEqual([...s.calls[0]].sort(), ALL);
  });

  it("catch-up plus a real event within the debounce is a single onChange", () => {
    const s = setup();
    const ch = s.channels[0];
    ch.cb("SUBSCRIBED");
    ch.cb("TIMED_OUT");
    ch.cb("SUBSCRIBED");
    assert.equal(s.calls.length, 0);
    ch.handlers[0]({ table: "shelves" });
    s.fire();
    assert.equal(s.calls.length, 1);
    assert.deepEqual([...s.calls[0]].sort(), ALL);
  });
});
