import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import {
  DEFAULT_LOCATION,
  DEFAULT_RADIUS_KM,
  getLocation,
  getRadiusKm,
  saveLocation,
  saveRadiusKm,
} from "../../public/js/location.js";

const originalStorage = globalThis.localStorage;

afterEach(() => {
  if (originalStorage === undefined) delete globalThis.localStorage;
  else globalThis.localStorage = originalStorage;
});

describe("device location", () => {
  it("uses Tel Aviv when storage is empty, broken, or unavailable", () => {
    globalThis.localStorage = { getItem: () => null };
    assert.deepEqual(getLocation(), DEFAULT_LOCATION);

    globalThis.localStorage = { getItem: () => "{" };
    assert.deepEqual(getLocation(), DEFAULT_LOCATION);

    globalThis.localStorage = { getItem: () => { throw new Error("blocked"); } };
    assert.deepEqual(getLocation(), DEFAULT_LOCATION);
  });

  it("rounds coordinates to three decimal places when saving", () => {
    let stored = "";
    globalThis.localStorage = {
      getItem: () => stored,
      setItem: (_key, value) => { stored = value; },
    };
    assert.equal(saveLocation({ label: "המיקום שלי", lat: 32.12349, lng: 34.98751, kind: "gps" }), true);
    assert.deepEqual(JSON.parse(stored), {
      label: "המיקום שלי",
      lat: 32.123,
      lng: 34.988,
      kind: "gps",
    });
  });
});

describe("distance radius", () => {
  it("defaults to 20 and saves every boundary and an interior value", () => {
    const values = new Map();
    globalThis.localStorage = {
      getItem: (key) => values.get(key) ?? null,
      setItem: (key, value) => values.set(key, value),
    };
    assert.equal(getRadiusKm(), DEFAULT_RADIUS_KM);
    for (const radius of [1, 37, 100]) {
      assert.equal(saveRadiusKm(radius), true);
      assert.equal(getRadiusKm(), radius);
    }
    assert.equal(saveRadiusKm("35"), true);
    assert.equal(getRadiusKm(), 35);
  });

  it("rejects invalid and out-of-range values without storing them", () => {
    const writes = [];
    globalThis.localStorage = {
      getItem: () => null,
      setItem: (...args) => writes.push(args),
    };
    for (const value of [0, 101, "abc", NaN]) assert.equal(saveRadiusKm(value), false);
    assert.deepEqual(writes, []);
  });
});
