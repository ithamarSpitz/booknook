import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { CITIES } from "../../public/js/location.js";
import { mount, saveCitySelection, saveDeviceLocation } from "../../public/js/settings.js";

const originalStorage = globalThis.localStorage;
const originalDocument = globalThis.document;
const originalInput = globalThis.HTMLInputElement;
const originalButton = globalThis.HTMLButtonElement;

afterEach(() => {
  if (originalStorage === undefined) delete globalThis.localStorage;
  else globalThis.localStorage = originalStorage;
  if (originalDocument === undefined) delete globalThis.document;
  else globalThis.document = originalDocument;
  if (originalInput === undefined) delete globalThis.HTMLInputElement;
  else globalThis.HTMLInputElement = originalInput;
  if (originalButton === undefined) delete globalThis.HTMLButtonElement;
  else globalThis.HTMLButtonElement = originalButton;
});

class FakeElement {
  constructor(className = "") {
    this.className = className;
    this.hidden = false;
    this.value = "";
    this.textContent = "";
    this.dataset = {};
    this.attributes = {};
    this.children = [];
    this.listeners = new Map();
    this.id = "";
    this.classList = {
      toggle: (name, force) => {
        const names = new Set(this.className.split(/\s+/).filter(Boolean));
        if (force) names.add(name);
        else names.delete(name);
        this.className = [...names].join(" ");
      },
    };
  }

  setAttribute(name, value) { this.attributes[name] = String(value); }
  removeAttribute(name) { delete this.attributes[name]; }
  addEventListener(name, listener) {
    const listeners = this.listeners.get(name) ?? [];
    listeners.push(listener);
    this.listeners.set(name, listeners);
  }
  removeEventListener(name, listener) {
    this.listeners.set(name, (this.listeners.get(name) ?? []).filter((item) => item !== listener));
  }
  append(...children) { this.children.push(...children); }
  replaceChildren(...children) { this.children = [...children]; }
  querySelectorAll(selector) {
    if (!selector.startsWith(".")) return [];
    const className = selector.slice(1);
    return this.children.filter((child) => child.className.split(/\s+/).includes(className));
  }
  contains(element) { return this.children.includes(element); }
  closest(selector) {
    return selector.startsWith(".") && this.className.split(/\s+/).includes(selector.slice(1))
      ? this
      : null;
  }
  async emit(name, patch = {}) {
    const event = {
      target: this,
      key: "",
      defaultPrevented: false,
      preventDefault() { this.defaultPrevented = true; },
      ...patch,
    };
    await Promise.all((this.listeners.get(name) ?? []).map((listener) => listener(event)));
    return event;
  }
}

function settingsFixture(localities) {
  globalThis.HTMLInputElement = FakeElement;
  globalThis.HTMLButtonElement = FakeElement;
  globalThis.document = {
    createElement: () => new FakeElement(),
    querySelector: () => null,
    getElementById: () => null,
  };
  const selectors = new Map([
    [".settings-form", new FakeElement("settings-form")],
    ['input[name="displayName"]', new FakeElement()],
    [".settings-field-error", new FakeElement("settings-field-error")],
    [".settings-save", new FakeElement("settings-save")],
    [".settings-logout", new FakeElement("settings-logout")],
    [".settings-location-current", new FakeElement("settings-location-current")],
    [".settings-use-location", new FakeElement("settings-use-location")],
    [".settings-city", new FakeElement("settings-city")],
    [".settings-city-list", new FakeElement("settings-city-list")],
    [".settings-radius-range", new FakeElement("settings-radius-range")],
    [".settings-radius-number", new FakeElement("settings-radius-number")],
  ]);
  const root = {
    markup: "",
    set innerHTML(value) { this.markup = value; },
    get innerHTML() { return this.markup; },
    querySelector: (selector) => selectors.get(selector) ?? null,
  };
  const ctx = {
    api: { getClient: () => ({ auth: { signOut: async () => {} } }) },
    data: { loadProfile: async () => "קורא בדוי" },
    loadLocalities: async () => localities,
  };
  return { root, ctx, get: (selector) => selectors.get(selector) };
}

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

  it("shows suggestions after two letters and ArrowDown plus Enter saves one", async () => {
    const values = new Map();
    globalThis.localStorage = {
      getItem: (key) => values.get(key) ?? null,
      setItem: (key, value) => values.set(key, value),
    };
    const fixture = settingsFixture([
      ["גבעה בדויה", 321234, 349876],
      ["גבעון דמיוני", 322345, 350987],
    ]);
    await mount(fixture.root, fixture.ctx);
    const input = fixture.get(".settings-city");
    const list = fixture.get(".settings-city-list");

    input.value = "גב";
    await input.emit("input");
    assert.equal(list.hidden, false);
    assert.equal(input.attributes["aria-expanded"], "true");
    assert.equal(list.querySelectorAll(".settings-city-option").length, 2);
    const arrow = await input.emit("keydown", { key: "ArrowDown" });
    assert.equal(arrow.defaultPrevented, true);
    const enter = await input.emit("keydown", { key: "Enter" });
    assert.equal(enter.defaultPrevented, true);
    assert.equal(JSON.parse(values.get("booknook.location")).label, "גבעה בדויה");
    assert.equal(input.value, "גבעה בדויה");
    assert.equal(list.hidden, true);
  });

  it("closes with Escape and renders a non-option row when nothing matches", async () => {
    globalThis.localStorage = { getItem: () => null, setItem() {} };
    const fixture = settingsFixture([["גבעה בדויה", 321234, 349876]]);
    await mount(fixture.root, fixture.ctx);
    const input = fixture.get(".settings-city");
    const list = fixture.get(".settings-city-list");

    input.value = "שם אחר";
    await input.emit("input");
    assert.equal(list.children.length, 1);
    assert.equal(list.children[0].className, "settings-city-none");
    assert.equal(list.children[0].textContent, "לא נמצא יישוב בשם הזה");
    assert.equal(list.children[0].attributes.role, undefined);
    await input.emit("keydown", { key: "Escape" });
    assert.equal(list.hidden, true);
    assert.equal(input.attributes["aria-expanded"], "false");
  });

  it("syncs the range and number, saves valid values, and restores invalid input", async () => {
    const values = new Map([["booknook.radius", "20"]]);
    globalThis.localStorage = {
      getItem: (key) => values.get(key) ?? null,
      setItem: (key, value) => values.set(key, value),
    };
    const fixture = settingsFixture([]);
    await mount(fixture.root, fixture.ctx);
    const range = fixture.get(".settings-radius-range");
    const number = fixture.get(".settings-radius-number");
    assert.equal(range.value, "20");
    assert.equal(number.value, "20");

    range.value = "37";
    await range.emit("input");
    assert.equal(number.value, "37");
    assert.equal(values.get("booknook.radius"), "37");

    number.value = "101";
    await number.emit("input");
    assert.equal(range.value, "37");
    await number.emit("blur");
    assert.equal(number.value, "37");
    assert.equal(range.value, "37");
  });
});
