import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { fileLabel, mount } from "../../public/js/fix.js";

const DEFAULT = "לא נבחרה תמונה";

describe("fileLabel", () => {
  it("defaults, keeps short names, truncates long ones in the middle", () => {
    assert.equal(fileLabel(null), DEFAULT);
    assert.equal(fileLabel(undefined), DEFAULT);
    assert.equal(fileLabel({ name: "a.png" }), "a.png");
    const long = `${"x".repeat(56)}.png`;
    assert.equal(long.length, 60);
    const out = fileLabel({ name: long });
    assert.ok([...out].length <= 32);
    assert.ok(out.includes("…"));
    assert.ok(out.endsWith(".png"));
  });
});

function setup(rows = []) {
  let click = null;
  let change = null;
  const nameSpan = { textContent: DEFAULT };
  const clearBtn = { hidden: true };
  const input = { name: "file", value: "x", files: [] };
  const box = {
    querySelector(sel) {
      if (sel.includes("fix-file-name")) return nameSpan;
      if (sel.includes("fix-file-clear")) return clearBtn;
      return input;
    },
  };
  input.closest = () => box;
  const inner = {
    innerHTML: "",
    addEventListener(t, h) { if (t === "click") click = h; if (t === "change") change = h; },
    removeEventListener() {},
    querySelector: () => null,
  };
  const client = {
    from(table) {
      const q = {
        select: () => q,
        eq: () => q,
        order: () => Promise.resolve({ data: table === "fix_reports" ? rows : [], error: null }),
      };
      return q;
    },
    rpc: async () => ({ data: null, error: null }),
  };
  const ctx = { api: { getClient: () => client, getSession: async () => null }, showToast() {} };
  const btn = { dataset: { act: "clear-file" }, closest() { return this; } };
  btn.closest = (s) => (s === ".fix-file" ? box : btn);
  return { root: { querySelector: () => inner }, inner, ctx, input, nameSpan, clearBtn,
    change: (ev) => change(ev), click: (ev) => click(ev), btn,
    newForm: () => click({ target: { dataset: { act: "new" }, closest() { return this; } } }),
    openChat: (id) => click({ target: { dataset: { act: "open", id }, closest() { return this; } } }) };
}

describe("file picker markup and behaviour", () => {
  it("renders label.fix-file with a visually-hidden real input and Hebrew button", async () => {
    const h = setup([{ id: "r1", kind: "bug", title: "תקלה", status: "new", updated_at: "2026-01-01" }]);
    await mount(h.root, h.ctx);
    await h.newForm();
    const formHtml = h.inner.innerHTML;
    await h.openChat("r1");
    for (const html of [formHtml, h.inner.innerHTML]) {
      assert.match(html, /<label class="fix-file">[\s\S]*<input type="file" name="file"[^>]*>[\s\S]*<\/label>/);
      assert.match(html, /בחירת תמונה/);
      assert.match(html, /הסרה/);
      assert.match(html, /<div class="fix-head">/);
      assert.doesNotMatch(html, /<header\b/);
      const tag = /<input type="file"[^>]*>/.exec(html)[0];
      assert.doesNotMatch(tag, /hidden|display\s*:\s*none/);
    }
  });

  it("change updates the name; הסרה clears it", async () => {
    const h = setup();
    await mount(h.root, h.ctx);
    assert.match(h.inner.innerHTML, /<div class="fix-head">/);
    assert.doesNotMatch(h.inner.innerHTML, /<header\b/);
    h.input.files = [{ name: "pic.png" }];
    h.change({ target: h.input });
    assert.equal(h.nameSpan.textContent, "pic.png");
    assert.equal(h.clearBtn.hidden, false);
    let prevented = false;
    await h.click({ target: h.btn, preventDefault() { prevented = true; } });
    assert.equal(h.input.value, "");
    assert.equal(h.nameSpan.textContent, DEFAULT);
    assert.equal(h.clearBtn.hidden, true);
    assert.ok(prevented);
  });
});

describe("fix.css", () => {
  const css = readFileSync(new URL("../../public/css/fix.css", import.meta.url), "utf8");
  it("has a sticky header scoped to #screen-fix", () => {
    const m = /#screen-fix\s+\.fix-head\s*\{([^}]*)\}/.exec(css);
    assert.ok(m);
    assert.match(m[1], /position:\s*sticky/);
    assert.match(m[1], /min-height:\s*(7[2-9]|[89]\d)px/);
    assert.match(m[1], /text-align:\s*start/);
  });
  it("hides the file input with clip/size, not display:none", () => {
    const rule = /\.fix-file input\[type="file"\]\s*\{([^}]*)\}/.exec(css)[1];
    assert.match(rule, /clip/);
    assert.match(rule, /width:\s*1px/);
    assert.doesNotMatch(rule, /display\s*:\s*none/);
  });
});
