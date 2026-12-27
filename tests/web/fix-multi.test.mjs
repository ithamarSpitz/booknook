import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { filesLabel, mount, validateFixForm, validateImages } from "../../public/js/fix.js";

const png = (name = "a.png") => ({ type: "image/png", size: 1000, name });

describe("validateImages", () => {
  it("accepts 0 and 5, rejects 6, bad type and big files", () => {
    assert.equal(validateImages([]), "");
    assert.equal(validateImages(Array.from({ length: 5 }, () => png())), "");
    assert.match(validateImages(Array.from({ length: 6 }, () => png())), /[א-ת]/);
    assert.match(validateImages([png(), { type: "image/gif", size: 1 }]), /[א-ת]/);
    assert.match(validateImages([{ type: "image/png", size: 5 * 1024 * 1024 + 1 }]), /[א-ת]/);
  });
  it("validateFixForm checks the optional files field", () => {
    const base = { kind: "bug", title: "כותרת", body: "" };
    assert.equal(validateFixForm({ ...base, files: [png(), png()] }).ok, true);
    assert.equal(validateFixForm({ ...base, files: Array.from({ length: 6 }, () => png()) }).ok, false);
    assert.equal(validateFixForm({ ...base, files: [] }).ok, false);
  });
});

describe("filesLabel", () => {
  it("handles 0, 1 and many", () => {
    assert.equal(filesLabel([]), "לא נבחרה תמונה");
    assert.equal(filesLabel([png("one.png")]), "one.png");
    assert.equal(filesLabel([png(), png(), png()]), "3 תמונות נבחרו");
  });
});

function harness(reportRows, messageRows) {
  const rpcCalls = [];
  const uploads = [];
  const inserts = [];
  const fields = {};
  const viewerHost = { innerHTML: "", hidden: true };
  let click = null;
  const inner = {
    innerHTML: "",
    addEventListener(t, h) { if (t === "click") click = h; },
    removeEventListener() {},
    querySelector(sel) {
      if (sel === ".fix-viewer") return viewerHost;
      const m = /\[name="(\w+)"\]/.exec(sel);
      if (sel.includes(":checked")) return { value: "bug" };
      return m ? fields[m[1]] ?? null : null;
    },
  };
  const client = {
    from(table) {
      const q = {
        select() { return q; },
        eq() { return q; },
        insert(row) { inserts.push(row); return Promise.resolve({ error: null }); },
        order() {
          return Promise.resolve({ data: table === "fix_reports" ? reportRows : messageRows, error: null });
        },
      };
      return q;
    },
    async rpc(name, args) { rpcCalls.push([name, args]); return { data: "rid", error: null }; },
    storage: {
      from() {
        return {
          async upload(path) { uploads.push(path); return { error: null }; },
          async createSignedUrl(path) { return { data: { signedUrl: `https://signed/${path}` }, error: null }; },
        };
      },
    },
  };
  const ctx = {
    api: { getClient: () => client, getSession: async () => ({ user: { id: "uid-1" } }) },
    showToast() {},
  };
  const btn = (act, data = {}) => ({ dataset: { act, ...data }, closest() { return this; } });
  return {
    root: { querySelector: () => inner },
    inner, ctx, rpcCalls, uploads, inserts, fields, viewerHost,
    press: (act, data) => click({ target: btn(act, data) }),
  };
}

const report = { id: "r1", kind: "bug", title: "כותרת", status: "new", updated_at: "2026-01-01", last_operator_at: null, user_seen_at: null };
const count = (html, re) => (html.match(re) ?? []).length;

describe("multi-image fix page", () => {
  it("submits 3 files as 3 uploads and p_image_paths", async () => {
    const h = harness([], []);
    await mount(h.root, h.ctx);
    await h.press("new");
    h.fields.title = { value: "כותרת" };
    h.fields.body = { value: "" };
    h.fields.file = { files: [png("1.png"), png("2.png"), png("3.png")] };
    await h.press("submit");
    assert.equal(h.uploads.length, 3);
    for (const p of h.uploads) assert.match(p, /^uid-1\//);
    const [name, args] = h.rpcCalls[0];
    assert.equal(name, "create_fix_report");
    assert.deepEqual(args.p_image_paths, h.uploads);
    assert.equal(args.p_image_path, h.uploads[0]);
  });

  it("sends a chat message with image_paths", async () => {
    const h = harness([report], []);
    await mount(h.root, h.ctx);
    await h.press("open", { id: "r1" });
    h.fields.message = { value: "" };
    h.fields.file = { files: [png(), png()] };
    await h.press("send");
    assert.equal(h.inserts.length, 1);
    assert.equal(h.inserts[0].image_paths.length, 2);
    assert.equal(h.inserts[0].image_path, h.inserts[0].image_paths[0]);
  });

  const msgs = [
    { id: "m1", author: "user", kind: "message", body: "x", image_path: "uid-1/r1/a.png", image_paths: ["uid-1/r1/a.png", "uid-1/r1/b.png", "uid-1/r1/c.png"], created_at: "2026-01-01T00:00:00Z" },
    { id: "m2", author: "operator", kind: "message", body: "old", image_path: "uid-1/r1/old.png", image_paths: null, created_at: "2026-01-02T00:00:00Z" },
  ];

  it("renders thumbnails for image_paths and for a legacy image_path", async () => {
    const h = harness([report], msgs);
    await mount(h.root, h.ctx);
    await h.press("open", { id: "r1" });
    assert.equal(count(h.inner.innerHTML, /class="fix-thumb"/g), 4);
    assert.match(h.inner.innerHTML, /signed\/uid-1\/r1\/old\.png/);
  });

  it("opens the viewer, steps and closes", async () => {
    const h = harness([report], msgs);
    await mount(h.root, h.ctx);
    await h.press("open", { id: "r1" });
    await h.press("thumb", { m: "0", i: "0" });
    assert.equal(h.viewerHost.hidden, false);
    assert.match(h.viewerHost.innerHTML, /uid-1\/r1\/a\.png/);
    await h.press("viewer-next");
    assert.match(h.viewerHost.innerHTML, /uid-1\/r1\/b\.png/);
    await h.press("viewer-prev");
    await h.press("viewer-prev");
    assert.match(h.viewerHost.innerHTML, /uid-1\/r1\/c\.png/);
    await h.press("viewer-close");
    assert.equal(h.viewerHost.hidden, true);
    await h.press("thumb", { m: "1", i: "0" });
    assert.doesNotMatch(h.viewerHost.innerHTML, /viewer-next/);
  });
});
