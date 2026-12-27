import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { mount } from "../../public/js/fix.js";

function harness(reportRows, messageRows) {
  const viewerHost = { innerHTML: "", hidden: true };
  let click = null;
  const inner = {
    innerHTML: "",
    addEventListener(t, h) { if (t === "click") click = h; },
    removeEventListener() {},
    querySelector(sel) { return sel === ".fix-viewer" ? viewerHost : null; },
  };
  const client = {
    from(table) {
      const q = {
        select() { return q; },
        eq() { return q; },
        order() { return Promise.resolve({ data: table === "fix_reports" ? reportRows : messageRows, error: null }); },
      };
      return q;
    },
    storage: {
      from() {
        return { async createSignedUrl(path) { return { data: { signedUrl: `https://signed/${path}` }, error: null }; } };
      },
    },
  };
  const ctx = {
    api: { getClient: () => client, getSession: async () => ({ user: { id: "uid-1" } }) },
    showToast() {},
  };
  const btn = (act, data = {}) => ({ dataset: { act, ...data }, closest() { return this; } });
  return { root: { querySelector: () => inner }, ctx, viewerHost, press: (act, data) => click({ target: btn(act, data) }) };
}

const report = { id: "r1", kind: "bug", title: "כותרת", status: "new", updated_at: "2026-01-01", last_operator_at: null, user_seen_at: null };
const msgs = [{ id: "m1", author: "user", kind: "message", body: "x", image_path: "uid-1/r1/a.png", image_paths: ["uid-1/r1/a.png", "uid-1/r1/b.png", "uid-1/r1/c.png"], created_at: "2026-01-01T00:00:00Z" }];

async function open() {
  const h = harness([report], msgs);
  await mount(h.root, h.ctx);
  await h.press("open", { id: "r1" });
  await h.press("thumb", { m: "0", i: "0" });
  return h;
}

describe("viewer RTL", () => {
  it("counter is ltr and reads current / total", async () => {
    const h = await open();
    assert.match(h.viewerHost.innerHTML, /<span class="fix-viewer-count" dir="ltr">1 \/ 3<\/span>/);
    await h.press("viewer-next");
    assert.match(h.viewerHost.innerHTML, /<span class="fix-viewer-count" dir="ltr">2 \/ 3<\/span>/);
  });

  it("nav buttons use svg chevrons pointing opposite ways", async () => {
    const h = await open();
    const html = h.viewerHost.innerHTML;
    const get = (act) => new RegExp(`data-act="${act}"[^>]*>([\\s\\S]*?)</button>`).exec(html)[1];
    const prev = get("viewer-prev");
    const next = get("viewer-next");
    for (const b of [prev, next]) {
      assert.match(b, /<svg/);
      assert.doesNotMatch(b, /[‹›]/);
    }
    const d = (b) => /<path d="([^"]+)"/.exec(b)[1];
    assert.notEqual(d(prev), d(next));
  });
});
