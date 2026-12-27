import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { DEFAULT_LOCATION, getLocation, saveLocation } from "../../public/js/location.js";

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
