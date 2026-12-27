import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isNearBottom, mount } from "../../public/js/fix.js";

describe("isNearBottom", () => {
  it("is true at and near the bottom, false far away", () => {
    assert.equal(isNearBottom({ scrollTop: 400, clientHeight: 600, scrollHeight: 1000 }), true);
    assert.equal(isNearBottom({ scrollTop: 281, clientHeight: 600, scrollHeight: 1000 }), true); // 119 px away
    assert.equal(isNearBottom({ scrollTop: 100, clientHeight: 600, scrollHeight: 1000 }), false); // 300 px away
  });
});

function harness(t) {
  const db = { reports: [{ id: "r1", kind: "bug", title: "כותרת", status: "new", updated_at: "2026-01-01", last_operator_at: null, user_seen_at: null }], messages: [] };
  const scrollCalls = [];
  const winListeners = {};
  const doc = { activeElement: null, documentElement: { scrollHeight: 1000 }, addEventListener() {}, removeEventListener() {}, querySelector() { return null; } };
  const win = {
    innerHeight: 600, scrollY: 400,
    scrollTo: (...a) => scrollCalls.push(a),
    addEventListener: (type, fn) => { winListeners[type] = fn; },
    removeEventListener: (type, fn) => { if (winListeners[type] === fn) delete winListeners[type]; },
  };
  for (const [key, value] of Object.entries({ document: doc, window: win })) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    t.after(() => {
      if (original) Object.defineProperty(globalThis, key, original);
      else delete globalThis[key];
    });
  }
  let click = null;
  let html = "";
  let imgs = [];
  let chip = null;
  const inner = {
    get innerHTML() { return html; },
    set innerHTML(v) {
      html = v;
      doc.documentElement.scrollHeight = 1000 + (v.match(/class="fix-msg /g) ?? []).length * 100;
      imgs = [];
      for (let i = 0; i < (v.match(/<img /g) ?? []).length; i++) {
        const ls = {};
        imgs.push({ complete: false, ls,
          addEventListener: (ty, fn) => { (ls[ty] ??= new Set()).add(fn); },
          removeEventListener: (ty, fn) => ls[ty]?.delete(fn) });
      }
      chip = /fix-new-chip"[^>]*hidden/.test(v) ? { hidden: true } : /fix-new-chip/.test(v) ? { hidden: false } : null;
    },
    addEventListener(type, h) { if (type === "click") click = h; },
    removeEventListener() {},
    querySelectorAll(sel) { return sel === ".fix-thread img" ? imgs : []; },
    querySelector(sel) { return sel === ".fix-new-chip" ? chip : null; },
  };
  const client = {
    from(table) {
      const result = () => ({ data: structuredClone(table === "fix_reports" ? db.reports : db.messages), error: null });
      const q = { select() { return q; }, eq() { return q; }, order() { return Promise.resolve(result()); },
        insert(row) { db.messages.push({ id: `n${db.messages.length}`, created_at: "2026-01-03T00:00:00Z", ...row }); return Promise.resolve({ error: null }); },
        then(res, rej) { return Promise.resolve(result()).then(res, rej); } };
      return q;
    },
    async rpc() { return { data: null, error: null }; },
    storage: { from: () => ({ async createSignedUrl(p) { return { data: { signedUrl: `https://x.test/${p}` }, error: null }; } }) },
  };
  const ctx = { api: { getClient: () => client, getSession: async () => ({ user: { id: "u" } }) }, showToast() {} };
  const btn = (act, id) => ({ dataset: { act, id }, closest() { return this; } });
  return { db, win, doc, scrollCalls, winListeners, inner, ctx, getImgs: () => imgs, getChip: () => chip,
    root: { querySelector: () => inner }, press: (a, id) => click({ target: btn(a, id) }) };
}

const reply = { id: "m1", author: "operator", kind: "message", body: "חדשה", created_at: "2026-01-02T00:00:00Z" };

async function chat(t) {
  const h = harness(t);
  const cleanup = await mount(h.root, h.ctx);
  t.after(cleanup);
  await h.press("open", "r1");
  return { ...h, cleanup };
}

const withImage = { ...reply, id: "m2", image_paths: ["a/b.png"] };
const near = (h) => { h.win.scrollY = h.doc.documentElement.scrollHeight - h.win.innerHeight; };
const fire = (h, type, el) => { for (const fn of el.ls[type] ?? []) fn(); };

describe("fix scroll", () => {
  it("opening a chat scrolls to the bottom", async (t) => {
    const h = harness(t);
    h.win.scrollY = 0; // arrives from the top of the list
    const cleanup = await mount(h.root, h.ctx);
    t.after(cleanup);
    await h.press("open", "r1");
    assert.deepEqual(h.scrollCalls, [[0, 1000]]);
  });

  it("image load re-pins while near the bottom", async (t) => {
    const h = harness(t);
    h.db.messages = [withImage];
    const cleanup = await mount(h.root, h.ctx);
    t.after(cleanup);
    await h.press("open", "r1");
    const [img] = h.getImgs();
    assert.ok(img);
    h.scrollCalls.length = 0;
    h.doc.documentElement.scrollHeight = 1800; // the image pushed content down
    fire(h, "load", img);
    assert.deepEqual(h.scrollCalls, [[0, 1800]]);
  });

  it("image load does not re-pin once the reader scrolled up", async (t) => {
    const h = harness(t);
    h.db.messages = [withImage];
    const cleanup = await mount(h.root, h.ctx);
    t.after(cleanup);
    await h.press("open", "r1");
    const [img] = h.getImgs();
    h.scrollCalls.length = 0;
    h.win.scrollY = 0;
    h.winListeners.scroll();
    fire(h, "load", img);
    fire(h, "error", img);
    assert.deepEqual(h.scrollCalls, []);
  });

  it("refresh with a new message near the bottom scrolls and shows no chip", async (t) => {
    const h = await chat(t);
    h.scrollCalls.length = 0;
    h.db.messages = [reply];
    await h.cleanup.refresh();
    assert.deepEqual(h.scrollCalls, [[0, 1100]]);
    assert.equal(h.getChip().hidden, true);
  });

  it("refresh with a new message while scrolled up shows the chip; clicking scrolls and hides it", async (t) => {
    const h = await chat(t);
    h.win.scrollY = 100;
    h.scrollCalls.length = 0;
    h.db.messages = [reply];
    await h.cleanup.refresh();
    assert.deepEqual(h.scrollCalls, []);
    assert.equal(h.getChip().hidden, false);
    await h.press("new-chip");
    assert.deepEqual(h.scrollCalls, [[0, 1100]]);
    assert.equal(h.getChip().hidden, true);
  });

  it("the chip hides once the reader reaches the bottom", async (t) => {
    const h = await chat(t);
    h.win.scrollY = 100;
    h.db.messages = [reply];
    await h.cleanup.refresh();
    assert.equal(h.getChip().hidden, false);
    near(h);
    h.winListeners.scroll();
    assert.equal(h.getChip().hidden, true);
  });

  it("sending one's own message always scrolls", async (t) => {
    const h = await chat(t);
    h.win.scrollY = 0;
    h.scrollCalls.length = 0;
    h.inner.innerHTML = h.inner.innerHTML; // keep html
    const fields = { message: { value: "שלום", files: [] } };
    const orig = h.inner.querySelector;
    h.inner.querySelector = (sel) => (sel === '[name="message"]' ? fields.message : orig(sel));
    await h.press("send");
    assert.deepEqual(h.scrollCalls, [[0, 1100]]);
    assert.equal(h.getChip().hidden, true);
  });

  it("leaving the chat removes the scroll listener and the image listeners", async (t) => {
    const h = harness(t);
    h.db.messages = [withImage];
    const cleanup = await mount(h.root, h.ctx);
    t.after(cleanup);
    await h.press("open", "r1");
    const [img] = h.getImgs();
    assert.ok(h.winListeners.scroll);
    await h.press("back");
    assert.equal(h.winListeners.scroll, undefined);
    assert.equal(img.ls.load.size, 0);
    assert.equal(img.ls.error.size, 0);
  });
});
