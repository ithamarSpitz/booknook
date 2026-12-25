import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('../../public/css/base.css', import.meta.url), 'utf8');
const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ sel: m[1].trim(), body: m[2] }));
const find = (re) => rules.filter((r) => re.test(r.sel));

test('drawer content scrolls inside the frame', () => {
  const r = find(/\.door-panel(\s+nav)?$/).filter((x) => /overflow-y:\s*(auto|scroll)/.test(x.body));
  assert.ok(r.length, 'scrolling rule');
  assert.ok(r.some((x) => /min-height:\s*0/.test(x.body)));
  assert.ok(find(/\.door-panel$/).some((x) => /min-height:\s*0/.test(x.body)));
});

test('short-viewport compaction exists', () => {
  assert.ok(/@media[^{]*max-height/.test(css) || /\.door-panel[^{]*\{[^}]*(clamp\(|dvh)/.test(css));
});

test('wood design kept', () => {
  const d = find(/^\.door$/).map((x) => x.body).join(';');
  assert.ok(d.includes('background:url("../assets/design-8.svg"'));
  assert.ok(/rotateY\(/.test(d));
});

test('nav link font stays >= 18px', () => {
  const r = find(/\.door-panel nav a$/).filter((x) => /font(-size)?:/.test(x.body));
  assert.ok(r.length);
  for (const x of r) {
    for (const m of x.body.matchAll(/font:[^;]*?(\d+)px/g)) assert.ok(+m[1] >= 18);
    const c = x.body.match(/font:[^;]*?clamp\((\d+)px/);
    if (c) assert.ok(+c[1] >= 18);
  }
});
