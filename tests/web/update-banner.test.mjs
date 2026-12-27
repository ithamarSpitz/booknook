import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('../../public/css/base.css', import.meta.url), 'utf8');
const rule = (sel) => {
  const re = new RegExp(`(?:^|\\n)\\s*${sel.replace(/[.[\]]/g, '\\$&')}\\s*\\{([^}]*)\\}`);
  const m = css.match(re);
  assert.ok(m, `missing rule ${sel}`);
  return m[1];
};

test('update banner text never wraps', () => {
  assert.match(rule('.update-banner span'), /white-space:\s*nowrap/);
});

test('update banner sizes to content within the viewport cap', () => {
  const r = rule('.update-banner');
  assert.match(r, /width:\s*max-content/);
  assert.match(r, /max-width:\s*92vw/);
});

test('update banner buttons do not shrink', () => {
  assert.match(rule('.update-banner button'), /flex:\s*none|flex-shrink:\s*0/);
});
