import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { canApprove, mount, statusLabel } from "../../public/js/fix.js";

const LABEL = "התקבלה הערה, אצל הצוות";

function harness(report) {
  const state = { report: { ...report }, inserts: [] };
  let click = null;
  const fields = {};
  const inner = {
    innerHTML: "",
    addEventListener(t, h) { if (t === "click") click = h; },
    removeEventListener() {},
    querySelector(sel) {
      const m = /\[name="(\w+)"\]/.exec(sel);
      return m ? fields[m[1]] ?? null : null;
    },
  };
  const client = {
    from(table) {
      const q = {
        select() { return q; },
        eq() { return q; },
        insert(row) {
          state.inserts.push(row);
          return Promise.resolve({ error: null });
        },
        order() {
          return Promise.resolve({ data: table === "fix_reports" ? [state.report] : [], error: null });
        },
      };
      return q;
    },
    async rpc() { return { data: null, error: null }; },
    storage: { from: () => ({}) },
  };
  const ctx = {
    api: { getClient: () => client, getSession: async () => ({ user: { id: "u" } }) },
    showToast() {},
  };
  const btn = (act, id) => ({ dataset: { act, id }, closest() { return this; } });
  return {
    state, inner, ctx, fields, root: { querySelector: () => inner },
    press: (act, id) => click({ target: btn(act, id) }),
  };
}

const base = { id: "r1", kind: "bug", title: "t", created_at: "2026-01-01", updated_at: "2026-01-02", last_operator_at: null, user_seen_at: null };

describe("answered proposals", () => {
  it("labels commented and hides approval", () => {
    assert.equal(statusLabel("commented"), LABEL);
    assert.equal(canApprove({ status: "commented" }), false);
  });

  it("hides the buttons right after the reader sends a message", async () => {
    const h = harness({ ...base, status: "proposed" });
    await mount(h.root, h.ctx);
    await h.press("open", "r1");
    assert.match(h.inner.innerHTML, /data-act="approve"/);
    assert.match(h.inner.innerHTML, /data-act="comment"/);
    h.fields.message = { value: "הערה" };
    h.state.report.status = "commented"; // what the server trigger does on insert
    await h.press("send");
    assert.equal(h.state.inserts.length, 1);
    assert.doesNotMatch(h.inner.innerHTML, /data-act="approve"/);
    assert.doesNotMatch(h.inner.innerHTML, /data-act="comment"/);
    assert.ok(h.inner.innerHTML.includes(LABEL));
  });

  it("shows the buttons again when a newer proposal is reloaded as proposed", async () => {
    const h = harness({ ...base, status: "commented" });
    await mount(h.root, h.ctx);
    await h.press("open", "r1");
    assert.doesNotMatch(h.inner.innerHTML, /data-act="approve"/);
    h.state.report.status = "proposed";
    await h.press("back");
    await h.press("open", "r1");
    assert.match(h.inner.innerHTML, /data-act="approve"/);
  });
});
