import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";

it("writes version.json and still stamps module refs", () => {
  const dest = mkdtempSync(join(tmpdir(), "bn-site-"));
  execFileSync("node", ["scripts/build-site.mjs", dest, "abc123"], { stdio: "pipe" });
  assert.deepEqual(JSON.parse(readFileSync(join(dest, "version.json"), "utf8")), { version: "abc123" });
  assert.match(readFileSync(join(dest, "js/main.js"), "utf8"), /from "\.\/api\.js\?v=abc123"/);
  assert.match(readFileSync(join(dest, "index.html"), "utf8"), /js\/main\.js\?v=abc123/);
});
