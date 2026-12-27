import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { CITIES } from "../../public/js/location.js";
import { saveCitySelection, saveDeviceLocation } from "../../public/js/settings.js";

const originalStorage = globalThis.localStorage;

afterEach(() => {
  if (originalStorage === undefined) delete globalThis.localStorage;
  else globalThis.localStorage = originalStorage;
});

describe("settings location", () => {
  it("picking a city saves it", () => {
    let stored = "";
    globalThis.localStorage = { setItem: (_key, value) => { stored = value; } };
    assert.equal(CITIES.length, 17);
    assert.equal(CITIES[0].label, "תל אביב");
    assert.equal(saveCitySelection("1"), true);
    assert.equal(JSON.parse(stored).label, CITIES[1].label);
  });

  it("a denied device location reports failure and keeps the old location", async () => {
    let stored = JSON.stringify({ label: CITIES[0].label, lat: CITIES[0].lat, lng: CITIES[0].lng, kind: "city" });
    globalThis.localStorage = {
      getItem: () => stored,
      setItem: (_key, value) => { stored = value; },
    };
    const messages = [];
    const geolocation = {
      getCurrentPosition: (_success, failure, options) => {
        assert.equal(options.timeout, 10000);
        failure();
      },
    };
    assert.equal(await saveDeviceLocation(geolocation, (message) => messages.push(message)), false);
    assert.equal(JSON.parse(stored).label, CITIES[0].label);
    assert.deepEqual(messages, ["לא הצלחנו לקבל מיקום"]);
  });
});
