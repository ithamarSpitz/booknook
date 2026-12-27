import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { mount } from "../../public/js/fix.js";

function harness(t) {
  const db = { reports: [], messages: [] };
  const fields = {};
  const rpcCalls = [];
  const scrollCalls = [];
  const doc = {
    activeElement: null,
    documentElement: { scrollHeight: 1000 },
    addEventListener() {}, removeEventListener() {}, querySelector() { return null; },
  };
  const win = { innerHeight: 600, scrollY: 400, scrollTo: (...args) => scrollCalls.push(args) };
  class FakeDataTransfer {
    files = [];
    items = { add: (file) => this.files.push(file) };
  }
  for (const [key, value] of Object.entries({ document: doc, window: win, DataTransfer: FakeDataTransfer })) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    t.after(() => {
      if (original) Object.defineProperty(globalThis, key, original);
      else delete globalThis[key];
    });
  }
  let click = null;
  let html = "";
  let fileName;
  let fileClear;
  const inner = {
    // innerHTML replaces controls in the browser: stale nodes must not retain
    // drafts on behalf of refresh(). Reset focus and selection as well.
    get innerHTML() { return html; },
    set innerHTML(value) {
      html = value;
      if (Object.values(fields).includes(doc.activeElement)) doc.activeElement = null;
      for (const key of Object.keys(fields)) delete fields[key];
      for (const [, name] of value.matchAll(/name="(\w+)"/g)) {
        fields[name] = {
          value: "", files: [], selectionStart: 0, selectionEnd: 0,
          focus() { doc.activeElement = this; },
          setSelectionRange(start, end) { this.selectionStart = start; this.selectionEnd = end; },
        };
      }
      fileName = { textContent: "לא נבחרה תמונה" };
      fileClear = { hidden: true };
      doc.documentElement.scrollHeight = 1000 + (value.match(/class="fix-msg /g) ?? []).length * 100;
    },
    addEventListener(type, handler) { if (type === "click") click = handler; },
    removeEventListener() {},
    querySelector(sel) {
      if (sel === ".fix-file-name") return fileName;
      if (sel === ".fix-file-clear") return fileClear;
      const m = /\[name="(\w+)"\]/.exec(sel);
      return m ? fields[m[1]] ?? null : null;
    },
  };
  const client = {
    from(table) {
      const result = () => ({ data: structuredClone(table === "fix_reports" ? db.reports : db.messages), error: null });
      const q = {
        select() { return q; }, eq() { return q; },
        order() { return Promise.resolve(result()); },
        then(resolve, reject) { return Promise.resolve(result()).then(resolve, reject); },
      };
      return q;
    },
    async rpc(name, args) { rpcCalls.push({ name, args }); return { data: null, error: null }; },
    storage: { from: () => ({ async createSignedUrl() { return { data: null, error: null }; } }) },
  };
  const ctx = { api: { getClient: () => client, getSession: async () => ({ user: { id: "u" } }) }, showToast() {} };
  const btn = (act, id) => ({ dataset: { act, id }, closest() { return this; } });
  return { db, fields, inner, ctx, doc, win, rpcCalls, scrollCalls,
    root: { querySelector: () => inner }, press: (a, id) => click({ target: btn(a, id) }) };
}

const report = (id, title) => ({ id, kind: "bug", title, status: "new", updated_at: "2026-01-01", last_operator_at: null, user_seen_at: null });
const reply = { id: "m1", author: "operator", kind: "message", body: "תשובה-חדשה", created_at: "2026-01-02T00:00:00Z" };

async function chat(t) {
  const h = harness(t);
  h.db.reports = [report("r1", "כותרת")];
  const cleanup = await mount(h.root, h.ctx);
  t.after(cleanup);
  await h.press("open", "r1");
  h.rpcCalls.length = 0; // Only calls made by refresh(), not openChat().
  return { ...h, cleanup };
}

describe("fix refresh", () => {
  it("list view shows a new report", async (t) => {
    const h = harness(t);
    const cleanup = await mount(h.root, h.ctx);
    assert.doesNotMatch(h.inner.innerHTML, /דיווח-חדש-אחד/);
    h.db.reports = [report("r1", "דיווח-חדש-אחד")];
    await cleanup.refresh();
    assert.match(h.inner.innerHTML, /דיווח-חדש-אחד/);
  });

  it("chat view shows a new operator message and restores text, focus and selection on the new composer", async (t) => {
    const h = await chat(t);
    const oldComposer = h.fields.message;
    oldComposer.value = "טיוטה שלי";
    oldComposer.focus();
    oldComposer.setSelectionRange(2, 5);
    h.db.messages = [reply];
    h.db.reports[0].status = "proposed";
    await h.cleanup.refresh();
    assert.match(h.inner.innerHTML, /תשובה-חדשה/);
    assert.match(h.inner.innerHTML, /data-act="approve"/);
    assert.notEqual(h.fields.message, oldComposer);
    assert.equal(h.fields.message.value, "טיוטה שלי");
    assert.equal(h.doc.activeElement, h.fields.message);
    assert.equal(h.fields.message.selectionStart, 2);
    assert.equal(h.fields.message.selectionEnd, 5);
  });

  it("restores chosen files and their label on the new file input", async (t) => {
    const h = await chat(t);
    const file = { name: "draft.png", type: "image/png", size: 16 };
    const oldInput = h.fields.file;
    oldInput.files = [file];
    h.db.messages = [reply];
    await h.cleanup.refresh();
    assert.notEqual(h.fields.file, oldInput);
    assert.equal(h.fields.file.files.length, 1);
    assert.equal(h.fields.file.files[0], file);
    assert.equal(h.inner.querySelector(".fix-file-name").textContent, file.name);
    assert.equal(h.inner.querySelector(".fix-file-clear").hidden, false);
  });

  for (const atBottom of [true, false]) {
    it(`refresh ${atBottom ? "follows new messages at the bottom" : "leaves the scroll and focus alone when reading earlier messages"}`, async (t) => {
      const h = await chat(t);
      h.win.scrollY = atBottom ? 400 : 100;
      h.db.messages = [reply];
      await h.cleanup.refresh();
      assert.equal(h.doc.documentElement.scrollHeight, 1100);
      assert.deepEqual(h.scrollCalls, atBottom ? [[0, 1100]] : []);
      assert.equal(h.doc.activeElement, null);
    });
  }

  it("marks new operator messages seen once, but not unchanged or reader-only messages", async (t) => {
    const h = await chat(t);
    await h.cleanup.refresh();
    assert.deepEqual(h.rpcCalls, []);
    h.db.messages = [reply];
    await h.cleanup.refresh();
    assert.deepEqual(h.rpcCalls, [{ name: "mark_fix_report_seen", args: { p_report_id: "r1" } }]);
    await h.cleanup.refresh();
    h.db.messages.push({ ...reply, id: "m2", author: "user", body: "הודעה שלי" });
    await h.cleanup.refresh();
    assert.equal(h.rpcCalls.length, 1);
  });

  it("form view is left alone", async (t) => {
    const h = harness(t);
    const cleanup = await mount(h.root, h.ctx);
    await h.press("new");
    const title = h.fields.title;
    title.value = "x";
    const html = h.inner.innerHTML;
    h.db.reports = [report("r2", "אחר")];
    await cleanup.refresh();
    assert.equal(h.inner.innerHTML, html);
    assert.equal(h.fields.title, title);
    assert.equal(h.fields.title.value, "x");
  });
});
