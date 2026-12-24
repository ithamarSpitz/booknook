import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  canApprove,
  imagePath,
  mount,
  statusLabel,
  validateFixForm,
  waitingCount,
} from "../../public/js/fix.js";

const png = { type: "image/png", size: 1000 };

describe("validateFixForm", () => {
  const base = { kind: "bug", title: "כותרת", body: "טקסט", file: null };
  it("accepts a valid form and trims", () => {
    const r = validateFixForm({ ...base, title: "  כותרת  " });
    assert.equal(r.ok, true);
    assert.equal(r.title, "כותרת");
  });
  it("rejects each broken rule with a Hebrew message", () => {
    const cases = [
      { ...base, title: "   " },
      { ...base, title: "א".repeat(121) },
      { ...base, body: "א".repeat(4001) },
      { ...base, body: "  ", file: null },
      { ...base, file: { type: "image/gif", size: 10 } },
      { ...base, file: { type: "image/png", size: 5 * 1024 * 1024 + 1 } },
      { ...base, kind: "other" },
    ];
    for (const c of cases) {
      const r = validateFixForm(c);
      assert.equal(r.ok, false);
      assert.match(r.error, /[א-ת]/);
    }
  });
  it("allows an image without text", () => {
    assert.equal(validateFixForm({ ...base, body: "", file: png }).ok, true);
  });
});

describe("pure helpers", () => {
  it("imagePath uses uid/report/uuid.ext from the mime type", () => {
    const p = imagePath("u1", "r1", { type: "image/jpeg" });
    assert.match(p, /^u1\/r1\/[0-9a-f-]{36}\.jpg$/);
    assert.match(imagePath("u1", "r1", { type: "image/webp" }), /\.webp$/);
    assert.match(imagePath("u1", "r1", png), /\.png$/);
  });
  it("waitingCount", () => {
    assert.equal(waitingCount([{ last_operator_at: null, user_seen_at: null }]), 0);
    assert.equal(waitingCount([{ last_operator_at: "2026-01-02T00:00:00Z", user_seen_at: null }]), 1);
    assert.equal(waitingCount([{ last_operator_at: "2026-01-02T00:00:00Z", user_seen_at: "2026-01-03T00:00:00Z" }]), 0);
    assert.equal(waitingCount([{ last_operator_at: "2026-01-04T00:00:00Z", user_seen_at: "2026-01-03T00:00:00Z" }]), 1);
  });
  it("statusLabel and canApprove", () => {
    const want = { new: "חדש", explained: "הוסבר", proposed: "הוצעה הצעה", approved: "אושר", in_progress: "בטיפול", done: "הושלם" };
    for (const [k, v] of Object.entries(want)) {
      assert.equal(statusLabel(k), v);
      assert.equal(canApprove({ status: k }), k === "proposed");
    }
  });
});

function harness(reportRows) {
  const rpcCalls = [];
  const uploads = [];
  const toasts = [];
  const fields = {};
  let click = null;
  const inner = {
    innerHTML: "",
    addEventListener(t, h) { if (t === "click") click = h; },
    removeEventListener() {},
    querySelector(sel) {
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
        order() {
          return Promise.resolve({ data: table === "fix_reports" ? reportRows : [], error: null });
        },
      };
      return q;
    },
    async rpc(name, args) { rpcCalls.push([name, args]); return { data: "rid", error: null }; },
    storage: {
      from(bucket) {
        return {
          async upload(path, file) { uploads.push([bucket, path, file]); return { error: null }; },
          async createSignedUrl() { return { data: { signedUrl: "https://x/y" }, error: null }; },
        };
      },
    },
  };
  const ctx = {
    api: { getClient: () => client, getSession: async () => ({ user: { id: "uid-1" } }) },
    showToast: (m) => toasts.push(m),
  };
  const btn = (act, id) => ({ dataset: { act, id }, closest() { return this; } });
  return {
    root: { querySelector: () => inner },
    inner, ctx, rpcCalls, uploads, toasts, fields,
    press: (act, id) => click({ target: btn(act, id) }),
  };
}

describe("fix mount", () => {
  const rows = [
    { id: "a", kind: "bug", title: "ראשון", status: "proposed", updated_at: "2026-01-02", last_operator_at: "2026-01-02T00:00:00Z", user_seen_at: null },
    { id: "b", kind: "suggestion", title: "שני", status: "new", updated_at: "2026-01-01", last_operator_at: null, user_seen_at: null },
  ];

  it("renders the list with chips, status and waiting dot", async () => {
    const h = harness(rows);
    await mount(h.root, h.ctx);
    assert.match(h.inner.innerHTML, /דיווח חדש/);
    assert.match(h.inner.innerHTML, /ראשון/);
    assert.match(h.inner.innerHTML, /הוצעה הצעה/);
    assert.match(h.inner.innerHTML, /fix-dot/);
    assert.match(h.inner.innerHTML, /הצעה לשיפור/);
  });

  it("submits via RPC with an image uploaded under <uid>/", async () => {
    const h = harness([]);
    await mount(h.root, h.ctx);
    await h.press("new");
    h.fields.title = { value: "כותרת" };
    h.fields.body = { value: "פירוט" };
    h.fields.file = { files: [{ type: "image/png", size: 10 }] };
    await h.press("submit");
    assert.equal(h.uploads.length, 1);
    assert.equal(h.uploads[0][0], "fix-images");
    assert.match(h.uploads[0][1], /^uid-1\//);
    const [name, args] = h.rpcCalls[0];
    assert.equal(name, "create_fix_report");
    assert.equal(args.p_kind, "bug");
    assert.equal(args.p_image_path, h.uploads[0][1]);
  });

  it("rejects an invalid form without calling the server", async () => {
    const h = harness([]);
    await mount(h.root, h.ctx);
    await h.press("new");
    h.fields.title = { value: "" };
    h.fields.body = { value: "x" };
    await h.press("submit");
    assert.equal(h.rpcCalls.length, 0);
  });

  it("opening a chat marks it seen; approve shows only for proposed", async () => {
    const h = harness(rows);
    await mount(h.root, h.ctx);
    await h.press("open", "a");
    assert.ok(h.rpcCalls.some(([n, a]) => n === "mark_fix_report_seen" && a.p_report_id === "a"));
    assert.match(h.inner.innerHTML, /data-act="approve"/);
    await h.press("approve");
    assert.ok(h.rpcCalls.some(([n, a]) => n === "approve_fix_proposal" && a.p_report_id === "a"));
    assert.doesNotMatch(h.inner.innerHTML, /data-act="approve"/);

    const h2 = harness(rows);
    await mount(h2.root, h2.ctx);
    await h2.press("open", "b");
    assert.doesNotMatch(h2.inner.innerHTML, /data-act="approve"/);
  });
});
