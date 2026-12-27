import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { attachPullRefresh } from "../../public/js/pull-refresh.js";

function setup({ scrollY = 0, open = false } = {}) {
  const handlers = {};
  const classes = new Set();
  const indicatorClasses = new Set();
  const indicator = { className: "", style: {}, classList: { add: (c) => indicatorClasses.add(c), remove: (c) => indicatorClasses.delete(c) }, setAttribute() {} };
  const doc = {
    body: { appendChild() {}, classList: { contains: (c) => classes.has(c) } },
    documentElement: { scrollTop: 0 },
    createElement: () => indicator,
    querySelector: (sel) => (open && sel.includes("#bk.on") ? {} : null),
  };
  const target = {
    scrollY, ownerDocument: doc,
    addEventListener(t, h) { handlers[t] = h; },
    removeEventListener() {},
  };
  let calls = 0;
  attachPullRefresh(target, { onRefresh: async () => { calls++; }, threshold: 70 });
  const touch = (y) => ({ touches: [{ clientY: y }], target: { nodeType: 1, scrollTop: 0, parentElement: null } });
  return {
    get calls() { return calls; },
    classes, indicatorClasses, handlers, touch,
    async pull(dy) {
      handlers.touchstart(touch(100));
      handlers.touchmove(touch(100 + dy));
      await handlers.touchend({});
    },
  };
}

describe("pull to refresh", () => {
  it("fires once past the threshold at scroll 0", async () => {
    const s = setup();
    await s.pull(120);
    assert.equal(s.calls, 1);
  });
  it("not below the threshold", async () => {
    const s = setup();
    await s.pull(30);
    assert.equal(s.calls, 0);
  });
  it("not when scrolled", async () => {
    const s = setup({ scrollY: 50 });
    await s.pull(120);
    assert.equal(s.calls, 0);
  });
  it("cancels a pull when a long-press drag starts during movement", async () => {
    const s = setup();
    s.handlers.touchstart(s.touch(100));
    s.handlers.touchmove(s.touch(140));
    assert.ok(s.indicatorClasses.has("visible"));
    s.classes.add("dragging");
    s.handlers.touchmove(s.touch(220));
    assert.equal(s.indicatorClasses.has("visible"), false);
    s.classes.delete("dragging");
    s.handlers.touchmove(s.touch(250));
    await s.handlers.touchend({});
    assert.equal(s.calls, 0);
    await s.pull(120);
    assert.equal(s.calls, 1);
  });
  it("cancels on release if dragging starts after the last move", async () => {
    const s = setup();
    s.handlers.touchstart(s.touch(100));
    s.handlers.touchmove(s.touch(220));
    s.classes.add("dragging");
    await s.handlers.touchend({});
    assert.equal(s.calls, 0);
    assert.equal(s.indicatorClasses.has("visible"), false);
  });
  it("not while the card is open", async () => {
    const s = setup({ open: true });
    await s.pull(120);
    assert.equal(s.calls, 0);
  });
});
