import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createUpdateCheck } from "../../public/js/update-check.js";

function setup(over = {}) {
  let t = 1000;
  const fetched = [];
  const found = [];
  const uc = createUpdateCheck({
    currentVersion: "v1",
    fetchVersion: async (x) => { fetched.push(x); return over.remote ?? "v1"; },
    onNewVersion: (v) => found.push(v),
    now: () => t,
    minIntervalMs: 60000,
    ...over.opts,
  });
  return { uc, fetched, found, tick: (ms) => { t += ms; } };
}

describe("update check", () => {
  it("same version -> no call", async () => {
    const s = setup();
    await s.uc.check();
    assert.deepEqual(s.found, []);
  });
  it("new version -> one call even when checked twice", async () => {
    const s = setup({ remote: "v2" });
    await s.uc.check();
    s.tick(120000);
    await s.uc.check();
    assert.deepEqual(s.found, ["v2"]);
  });
  it("is throttled by minIntervalMs", async () => {
    const s = setup();
    await s.uc.check();
    s.tick(1000);
    await s.uc.check();
    assert.equal(s.fetched.length, 1);
    s.tick(60000);
    await s.uc.check();
    assert.equal(s.fetched.length, 2);
  });
  it("null currentVersion -> no fetch", async () => {
    const s = setup({ opts: { currentVersion: null } });
    await s.uc.check();
    assert.equal(s.fetched.length, 0);
  });
});
