import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, describe, it } from "node:test";
import {
  createWhereToGet,
  distanceKm,
  EVRIT_HOME,
  cannotCheckText,
  emptyText,
  formatDistance,
  noneCheckableText,
  notCheckedNowText,
  onlineLinks,
  PENDING_DELAYS_MS,
  searchAuthor,
  searchTitle,
  sortByDistance,
} from "../../public/js/where-to-get.js";

const savedDocument = globalThis.document;

afterEach(() => {
  if (savedDocument === undefined) delete globalThis.document;
  else globalThis.document = savedDocument;
});

function matches(node, selector) {
  if (node.nodeType !== 1) return false;
  if (selector === "[data-online]") return Object.hasOwn(node.dataset, "online");
  const attribute = selector.match(/^\[([^=]+)="([^"]+)"\]$/);
  if (attribute) return node.attributes[attribute[1]] === attribute[2];
  if (selector.startsWith(".")) {
    return node.className.split(/\s+/).includes(selector.slice(1));
  }
  return node.tagName === selector.toUpperCase();
}

function descendants(node, selector) {
  const found = [];
  for (const child of node.childNodes) {
    if (matches(child, selector)) found.push(child);
    if (child.nodeType === 1) found.push(...descendants(child, selector));
  }
  return found;
}

function textNode(text) {
  return {
    nodeType: 3,
    parentElement: null,
    get textContent() { return text; },
    set textContent(value) { text = String(value); },
  };
}

function element(tag = "div", className = "") {
  let ownText = "";
  return {
    nodeType: 1,
    tagName: tag.toUpperCase(),
    className,
    hidden: false,
    dataset: {},
    attributes: {},
    childNodes: [],
    parentElement: null,
    get children() { return this.childNodes.filter((child) => child.nodeType === 1); },
    get textContent() {
      return ownText + this.childNodes.map((child) => child.textContent).join("");
    },
    set textContent(value) {
      ownText = String(value);
      this.childNodes = [];
    },
    setAttribute(name, value) { this.attributes[name] = String(value); },
    append(...nodes) {
      for (const node of nodes) {
        node.parentElement = this;
        this.childNodes.push(node);
      }
    },
    replaceChildren(...nodes) {
      ownText = "";
      this.childNodes = [];
      this.append(...nodes);
    },
    after(node) {
      const siblings = this.parentElement?.childNodes;
      if (!siblings) return;
      node.parentElement = this.parentElement;
      siblings.splice(siblings.indexOf(this) + 1, 0, node);
    },
    querySelector(selector) { return descendants(this, selector)[0] ?? null; },
    querySelectorAll(selector) { return descendants(this, selector); },
  };
}

function fixture() {
  const document = {
    createElement: (tag) => element(tag),
    createElementNS: (_namespace, tag) => element(tag),
    createTextNode: (text) => textNode(text),
  };
  globalThis.document = document;

  const section = element("section", "bk-where");
  const online = element("div", "where-online-links");
  for (const name of ["steimatzky", "booknet", "evrit"]) {
    const link = element("a");
    link.dataset.online = name;
    online.append(link);
  }
  const simania = element("a", "where-simania");
  const caption = element("span", "where-location-label");
  const list = element("ul", "where-list");
  section.append(online, simania, caption, list);
  return { section, online, simania, caption, list };
}

function book(patch = {}) {
  return {
    simania_id: Number(true),
    title: "כותרת בדיקה",
    author: "מחבר בדיקה",
    ...patch,
  };
}

function place(name, patch = {}) {
  return {
    id: `place-${name}`,
    code: `code-${name}`,
    name,
    type: "library",
    address: `כתובת ${name}`,
    phone: "03-555-0100",
    website: "https://example.test/branch",
    lat: 32.081,
    lng: 34.781,
    ...patch,
  };
}

function ok(places) {
  return { source: "tlv-libraries", status: "ok", places };
}

function pending(source = "tlv-libraries") {
  return { source, status: "pending" };
}

function controller(section, callFunction, options = {}) {
  return createWhereToGet(section, {
    callFunction,
    getLocation: () => ({ label: "תל אביב", lat: 32.0809, lng: 34.7806 }),
    ...options,
  });
}

function delay(ms = 0) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe("where-to-get", () => {
  it("fills encoded online links synchronously and hides Simania for an English edition", () => {
    const { section, online, simania, list } = fixture();
    let calls = 0;
    controller(section, async () => { calls += 1; }).show(book({ simania_id: -Number(true) }));

    const titleQuery = encodeURIComponent("כותרת בדיקה");
    const titleAndAuthorQuery = encodeURIComponent("כותרת בדיקה מחבר בדיקה");
    const links = online.querySelectorAll("[data-online]");
    assert.equal(links[0].href, `https://www.steimatzky.co.il/catalogsearch/result/?q=${titleAndAuthorQuery}`);
    assert.equal(links[1].href, `https://www.booknet.co.il/%D7%97%D7%99%D7%A4%D7%95%D7%A9?q=${titleQuery}`);
    assert.equal(simania.hidden, true);
    assert.equal(list.querySelector(".where-empty").textContent, `↑${cannotCheckText()}.`);
    assert.equal(calls, 0);
  });

  it("cleans noisy title and author text for search", () => {
    assert.equal(
      searchTitle("  אגדה בדויה [מהדורה חדשה] (כרך ראשון) : כותרת משנה   "),
      "אגדה בדויה",
    );
    assert.equal(searchAuthor("  רינה בדויה (ר. בדויה)  "), "רינה בדויה");
    assert.equal(searchAuthor(null), "");
  });

  it("uses clean store-specific queries for a made-up book", () => {
    const links = onlineLinks(book({
      title: "אגדה בדויה [מהדורה חדשה]",
      author: "רינה בדויה (ר. בדויה)",
    }));
    const titleQuery = encodeURIComponent("אגדה בדויה");
    const combinedQuery = encodeURIComponent("אגדה בדויה רינה בדויה");
    assert.equal(
      links.steimatzky,
      `https://www.steimatzky.co.il/catalogsearch/result/?q=${combinedQuery}`,
    );
    assert.equal(
      links.booknet,
      `https://www.booknet.co.il/%D7%97%D7%99%D7%A4%D7%95%D7%A9?q=${titleQuery}`,
    );
  });

  it("offers exactly the two store links that have addressable search results", () => {
    assert.equal(onlineLinks(book()).evrit, EVRIT_HOME);
    const html = readFileSync(new URL("../../public/index.html", import.meta.url), "utf8");
    assert.deepEqual(
      [...html.matchAll(/data-online="([^"]+)"/g)].map((match) => match[1]),
      ["steimatzky", "booknet", "evrit"],
    );
  });

  it("shows two skeleton cards before starting the lookup in a macrotask", async () => {
    const { section, list } = fixture();
    let calls = 0;
    let finish;
    const pending = new Promise((resolve) => { finish = resolve; });
    controller(section, () => {
      calls += 1;
      return pending;
    }).show(book());

    assert.equal(list.querySelectorAll(".where-skeleton").length, 2);
    assert.equal(calls, 0);
    await delay();
    assert.equal(calls, 1);
    finish(ok([]));
    await delay();
  });

  it("renders valid places nearest first with details, labels, and available icons", async () => {
    const { section, list } = fixture();
    const places = [
      place("רחוק", { lat: 32.18, lng: 34.88, type: "store" }),
      place("ביניים", { lat: 32.09, lng: 34.79, phone: null }),
      place("קרוב"),
    ];
    controller(section, async () => ok(places)).show(book());
    await delay();

    const cards = list.querySelectorAll(".where-place");
    assert.equal(cards.length, 3);
    assert.deepEqual(cards.map((card) => card.querySelector(".where-place-name").textContent), [
      "קרוב",
      "ביניים",
      "רחוק",
    ]);
    assert.equal(cards[0].querySelector(".where-type").textContent, "ספרייה");
    assert.match(cards[0].querySelector("small").textContent, /כתובת קרוב · \d+ מ׳/);
    assert.equal(cards[1].querySelector('[aria-label="חיוג"]'), null);
    assert.ok(cards[0].querySelector('[aria-label="חיוג"]'));
    assert.ok(cards[0].querySelector('[aria-label="אתר"]'));
    assert.ok(cards[0].querySelector('[aria-label="ניווט"]'));
    assert.equal(cards[2].querySelector(".where-type").textContent, "חנות");
  });

  it("filters fresh places by radius and keeps distance in its own line-two element", async () => {
    const { section, list, caption } = fixture();
    const places = [
      place("קרוב", { lat: 32.108 }),
      place("רחוק", { lat: 32.351 }),
    ];
    controller(section, async () => ok(places), { getRadiusKm: () => 5 }).show(book());
    await delay();

    const cards = list.querySelectorAll(".where-place");
    assert.deepEqual(cards.map((card) => card.querySelector(".where-place-name").textContent), ["קרוב"]);
    assert.equal(caption.textContent, "תל אביב · עד 5 ק״מ");
    assert.equal(cards[0].querySelector(".where-address").textContent, "כתובת קרוב");
    assert.match(cards[0].querySelector(".where-distance").textContent, /ק״מ/);
    assert.equal(
      cards[0].querySelector("small").textContent,
      `${cards[0].querySelector(".where-address").textContent} · ${cards[0].querySelector(".where-distance").textContent}`,
    );
  });

  it("shows the radius empty state and sellers link only for a positive Simania id", async () => {
    const positive = book();
    const first = fixture();
    controller(first.section, async () => ok([
      place("מחוץ לטווח", { lat: 32.351 }),
    ]), { getRadiusKm: () => 5 }).show(positive);
    await delay();

    const positiveEmpty = first.list.querySelector(".where-empty");
    assert.equal(
      positiveEmpty.textContent,
      `↑${emptyText(5)}, או לראות אצל אילו מוכרים יש את הספר.`,
    );
    const sellers = positiveEmpty.querySelector(".where-empty-sellers");
    assert.equal(sellers.href, onlineLinks(positive).simania);
    assert.equal(sellers.target, "_blank");
    assert.equal(sellers.rel, "noopener");

    const second = fixture();
    controller(second.section, async () => ok([]), { getRadiusKm: () => 5 })
      .show(book({ simania_id: 0 }));
    assert.equal(second.list.querySelector(".where-empty").textContent, `↑${cannotCheckText()}.`);
    assert.equal(second.list.querySelector(".where-empty-sellers"), null);
  });

  it("filters the cached unfiltered places using the current radius", async () => {
    const { section, list } = fixture();
    let radius = 100;
    let calls = 0;
    const where = controller(section, async () => {
      calls += 1;
      return ok([
        place("קרוב", { lat: 32.108 }),
        place("רחוק", { lat: 32.351 }),
      ]);
    }, { getRadiusKm: () => radius });

    where.show(book());
    await delay();
    assert.equal(list.querySelectorAll(".where-place").length, 2);
    radius = 5;
    where.show(book());
    assert.deepEqual(
      list.querySelectorAll(".where-place-name").map((node) => node.textContent),
      ["קרוב"],
    );
    assert.equal(calls, 1);
  });

  it("shows the exact empty state for a validated response with no places", async () => {
    const { section, list } = fixture();
    controller(section, async () => ok([])).show(book());
    await delay();
    assert.equal(
      list.querySelector(".where-empty").textContent,
      `↑${emptyText(20)}, או לראות אצל אילו מוכרים יש את הספר.`,
    );
  });

  it("treats rejection, timeout, unknown, and malformed data as uncached empty results", async () => {
    const cases = [
      () => Promise.reject(new Error("failure")),
      () => new Promise(() => {}),
      async () => ({ source: "tlv-libraries", status: "unknown", places: [] }),
      async () => ({ source: "tlv-libraries", status: "ok", places: [{}] }),
    ];

    for (const response of cases) {
      const { section, list } = fixture();
      let calls = 0;
      const where = controller(section, () => {
        calls += 1;
        return response();
      }, { timeoutMs: 5 });
      assert.doesNotThrow(() => where.show(book()));
      await delay(12);
      assert.equal(
        list.querySelector(".where-empty").textContent,
        `↑${notCheckedNowText()}, או לראות אצל אילו מוכרים יש את הספר.`,
      );

      where.show(book());
      await delay(12);
      assert.equal(calls, 2, "unknown results are retried instead of cached");
    }
  });

  it("retries a pending source with the same body and renders its later result", async () => {
    const { section, list } = fixture();
    const bodies = [];
    const where = controller(section, async (_name, body) => {
      bodies.push(body);
      return bodies.length === 1 ? pending() : ok([place("אחרי המתנה")]);
    }, { pendingDelaysMs: [1] });

    where.show(book());
    await delay(10);

    assert.deepEqual(bodies, [
      { simania_id: Number(true) },
      { simania_id: Number(true) },
    ]);
    assert.equal(list.querySelector(".where-place-name").textContent, "אחרי המתנה");
  });

  it("gives up honestly after every pending retry", async () => {
    const { section, list } = fixture();
    let calls = 0;
    controller(section, async () => {
      calls += 1;
      return pending();
    }, { pendingDelaysMs: [1, 1] }).show(book());

    await delay(15);

    assert.equal(calls, 3);
    assert.equal(
      list.querySelector(".where-empty").textContent,
      `↑${notCheckedNowText()}, או לראות אצל אילו מוכרים יש את הספר.`,
    );
  });

  it("retries a source that stays pending six times over the default schedule", async (context) => {
    assert.deepEqual([...PENDING_DELAYS_MS], [1500, 2500, 3500, 4500, 5000, 5000]);
    context.mock.timers.enable({ apis: ["setTimeout"] });
    const flush = () => new Promise((resolve) => setImmediate(resolve));
    const { section, list } = fixture();
    let calls = 0;
    controller(section, async () => {
      calls += 1;
      return pending();
    }).show(book());

    context.mock.timers.tick(0);
    await flush();
    assert.equal(calls, 1);

    for (const [index, delayMs] of PENDING_DELAYS_MS.entries()) {
      assert.equal(list.querySelector(".where-empty"), null);
      context.mock.timers.tick(delayMs);
      await flush();
      assert.equal(calls, index + 2);
    }

    assert.equal(calls, 7);
    assert.equal(
      list.querySelector(".where-empty").textContent,
      `↑${notCheckedNowText()}${sellersSuffix}`,
    );
  });

  it("renders a settled source while another source is pending", async () => {
    const { section, list } = fixture();
    const delayedSource = {
      name: "where-to-get",
      body: { source: "delayed-library" },
      points: [[320809, 347806]],
    };
    controller(section, async (_name, body) => (
      body.source === "delayed-library"
        ? pending("delayed-library")
        : ok([place("מלאי מיידי")])
    ), { extraSources: [delayedSource], pendingDelaysMs: [10] }).show(book());

    await delay(3);
    assert.equal(list.querySelector(".where-place-name").textContent, "מלאי מיידי");
    assert.equal(list.querySelectorAll(".where-skeleton").length, 1);

    await delay(15);
    assert.equal(list.querySelector(".where-place-name").textContent, "מלאי מיידי");
  });

  it("keeps a skeleton beside places while another source is still in flight", async () => {
    const { section, list } = fixture();
    const delayedSource = {
      name: "where-to-get",
      body: { source: "delayed-library" },
      points: [[320809, 347806]],
    };
    let finishDelayed;
    const delayed = new Promise((resolve) => { finishDelayed = resolve; });
    controller(section, (_name, body) => (
      body.source === "delayed-library"
        ? delayed
        : Promise.resolve(ok([place("מלאי מיידי")]))
    ), { extraSources: [delayedSource] }).show(book());

    await delay();
    assert.equal(list.querySelector(".where-place-name").textContent, "מלאי מיידי");
    assert.equal(list.querySelectorAll(".where-skeleton").length, 1);

    finishDelayed({ source: "delayed-library", status: "ok", places: [] });
    await delay();
    assert.equal(list.querySelectorAll(".where-skeleton").length, 0);
    assert.equal(list.querySelector(".where-place-name").textContent, "מלאי מיידי");
    assert.equal(list.querySelector(".where-empty"), null);
  });

  it("cancels a book's pending retries when another book is shown", async () => {
    const { section } = fixture();
    const firstId = Number(true);
    const secondId = firstId + Number(true);
    const calls = [];
    const where = controller(section, async (_name, body) => {
      calls.push(body.simania_id);
      return body.simania_id === firstId ? pending() : ok([]);
    }, { pendingDelaysMs: [10, 10] });

    where.show(book({ simania_id: firstId }));
    await delay(3);
    where.show(book({ simania_id: secondId }));
    await delay(30);

    assert.equal(calls.filter((id) => id === firstId).length, 1);
    assert.equal(calls.filter((id) => id === secondId).length, 1);
  });

  it("drops a late result after another book is shown", async () => {
    const { section, list } = fixture();
    const resolvers = [];
    const where = controller(section, () => new Promise((resolve) => resolvers.push(resolve)));
    where.show(book({ title: "כותרת א" }));
    await delay();
    where.show(book({ simania_id: Number(true) + Number(true), title: "כותרת ב" }));
    await delay();

    resolvers[1](ok([place("חדש")]));
    await delay();
    resolvers[0](ok([place("ישן")]));
    await delay();

    assert.deepEqual(
      list.querySelectorAll(".where-place-name").map((node) => node.textContent),
      ["חדש"],
    );
  });

  it("reuses a validated result for the same book within ten minutes", async () => {
    const { section } = fixture();
    let calls = 0;
    let clock = 1000;
    const where = controller(section, async () => {
      calls += 1;
      return ok([place("מטמון")]);
    }, { now: () => clock });

    where.show(book());
    await delay();
    clock += 9 * 60 * 1000;
    where.show(book());
    await delay();
    assert.equal(calls, 1);
  });

  it("formats distances and computes a known coordinate pair within one percent", () => {
    assert.equal(formatDistance(0.42), "450 מ׳");
    assert.equal(formatDistance(2.14), "2.1 ק״מ");
    const from = { lat: 32.0809, lng: 34.7806 };
    const to = { lat: 31.7683, lng: 35.2137 };
    assert.ok(Math.abs(distanceKm(from, to) - 53.66) / 53.66 < 0.01);
    assert.deepEqual(
      sortByDistance([place("רחוק", to), place("קרוב")], from).map((item) => item.name),
      ["קרוב", "רחוק"],
    );
  });

  it("draws each place card icon link as an svg without text", async () => {
    const { section, list } = fixture();
    controller(section, async () => ok([place("אייקון")])).show(book());
    await delay();

    const icons = list.querySelectorAll(".where-icon");
    assert.deepEqual(icons.map((link) => link.attributes["aria-label"]), ["חיוג", "אתר", "ניווט"]);
    for (const link of icons) {
      assert.ok(link.querySelector("svg"));
      assert.equal(link.textContent, "");
    }
  });

  it("navigates to the place name and address", async () => {
    const { section, list } = fixture();
    const destination = place("ספרייה בדויה", { address: "רחוב דמיוני 7" });
    controller(section, async () => ok([destination])).show(book());
    await delay();

    const href = list.querySelector('[aria-label="ניווט"]').href;
    const url = new URL(href);
    assert.equal(url.searchParams.get("destination"), "ספרייה בדויה, רחוב דמיוני 7");
  });

  it("gives each skeleton card three round icon placeholders", async () => {
    const { section, list } = fixture();
    controller(section, async () => ok([])).show(book());

    for (const card of list.querySelectorAll(".where-skeleton")) {
      const { children } = card.querySelector(".where-sk-icons");
      assert.equal(children.length, 3);
      assert.ok(children.every((child) => child.className === "where-sk-icon"));
    }
    await delay();
  });

  const sellersSuffix = ", או לראות אצל אילו מוכרים יש את הספר.";
  const farCoverage = {
    getLocation: () => ({ label: "מקום בדוי", lat: 32.72, lng: 34.8 }),
    coverage: [[320000, 348000]],
  };

  it("says no place can be checked, without a lookup or skeletons, when none is in range", async () => {
    const { section, list } = fixture();
    let calls = 0;
    controller(section, async () => { calls += 1; return ok([]); }, {
      ...farCoverage,
      getRadiusKm: () => 20,
    }).show(book());

    assert.equal(list.querySelectorAll(".where-skeleton").length, 0);
    assert.equal(list.querySelector(".where-empty").textContent, `↑${noneCheckableText(20)}${sellersSuffix}`);
    await delay();
    assert.equal(calls, 0);
  });

  it("looks up from the same origin once the radius reaches a coverage point", async () => {
    const { section } = fixture();
    let calls = 0;
    controller(section, async () => { calls += 1; return ok([]); }, {
      ...farCoverage,
      getRadiusKm: () => 100,
    }).show(book());
    await delay();
    assert.equal(calls, 1);
  });

  it("says not in stock when every source is validated and no place is in range", async () => {
    const { section, list } = fixture();
    controller(section, async () => ok([place("מחוץ לטווח", { lat: 32.351 })]), {
      getRadiusKm: () => 5,
    }).show(book());
    await delay();
    assert.equal(list.querySelector(".where-empty").textContent, `↑${emptyText(5)}${sellersSuffix}`);
  });

  it("says stock could not be checked after a rejected lookup", async () => {
    const { section, list } = fixture();
    controller(section, () => Promise.reject(new Error("failure"))).show(book());
    await delay();
    assert.equal(list.querySelector(".where-empty").textContent, `↑${notCheckedNowText()}${sellersSuffix}`);
  });

  it("says stock cannot be checked for a non-positive id, without the sellers link", () => {
    const { section, list } = fixture();
    controller(section, async () => ok([])).show(book({ simania_id: -Number(true) }));
    assert.equal(list.querySelector(".where-empty").textContent, `↑${cannotCheckText()}.`);
    assert.equal(list.querySelector(".where-empty-sellers"), null);
  });

  const productUrl = "https://www.e-vrit.co.il/product/1000/";
  const evritHref = (online) => online.querySelectorAll("[data-online]")[2].href;
  const storeExtra = {
    name: "where-to-get",
    body: { source: "goldmund" },
    points: [[328101, 350009]],
  };
  const goldmundOk = (places) => ({ source: "goldmund", status: "ok", places });
  const storePlace = () => place("חנות בדויה", { type: "store", lat: 32.8101, lng: 35.0009 });
  const inHaifa = () => ({ label: "מקום בדוי", lat: 32.79, lng: 34.99 });

  it("links the resolved Ivrit product page and otherwise the home page", async () => {
    const cases = [
      [async () => productUrl, productUrl],
      [async () => null, EVRIT_HOME],
      [() => Promise.reject(new Error("failure")), EVRIT_HOME],
      [async () => "https://www.e-vrit.co.il/search/x", EVRIT_HOME],
      [async () => "https://example.test/product/1000/", EVRIT_HOME],
    ];
    for (const [resolveEvrit, expected] of cases) {
      const { section, online } = fixture();
      controller(section, async () => ok([]), { resolveEvrit }).show(book());
      await delay();
      assert.equal(evritHref(online), expected);
    }
  });

  it("drops a slow Ivrit result for another book and resolves each book once", async () => {
    const { section, online } = fixture();
    const resolvers = new Map();
    let calls = 0;
    const where = controller(section, async () => ok([]), {
      resolveEvrit: (id) => {
        calls += 1;
        return new Promise((resolve) => resolvers.set(id, resolve));
      },
    });

    where.show(book({ simania_id: 1 }));
    where.show(book({ simania_id: 2 }));
    resolvers.get(1)(productUrl);
    await delay();
    assert.equal(evritHref(online), EVRIT_HOME);

    where.show(book({ simania_id: 1 }));
    await delay();
    assert.equal(evritHref(online), productUrl);
    assert.equal(calls, 2);
  });

  it("does not resolve Ivrit for a negative id", () => {
    const { section, online } = fixture();
    let calls = 0;
    controller(section, async () => ok([]), { resolveEvrit: async () => { calls += 1; } })
      .show(book({ simania_id: -1 }));
    assert.equal(evritHref(online), EVRIT_HOME);
    assert.equal(calls, 0);
  });

  it("calls only the in-range extra source and reports its outcome", async () => {
    const cases = [
      [async () => goldmundOk([storePlace()]), null],
      [async () => goldmundOk([]), emptyText(20)],
      [() => Promise.reject(Object.assign(new Error("failure"), { status: 500 })), notCheckedNowText()],
    ];
    for (const [response, message] of cases) {
      const { section, list } = fixture();
      const bodies = [];
      controller(section, (_name, body) => {
        bodies.push(body);
        return response();
      }, { getLocation: inHaifa, extraSources: [storeExtra] }).show(book());
      await delay();

      assert.deepEqual(bodies, [{ simania_id: 1, source: "goldmund" }]);
      if (message) {
        assert.equal(list.querySelector(".where-empty").textContent, `↑${message}${sellersSuffix}`);
      } else {
        assert.equal(list.querySelector(".where-place-name").textContent, "חנות בדויה");
        assert.equal(list.querySelector(".where-type").textContent, "חנות");
      }
    }
  });

  it("renders both sources by distance, and keeps one source when the other fails", async () => {
    for (const fails of [false, true]) {
      const { section, list } = fixture();
      let calls = 0;
      controller(section, async (_name, body) => {
        calls += 1;
        if (body.source !== "goldmund") return ok([place("ספרייה")]);
        if (fails) throw new Error("failure");
        return goldmundOk([storePlace()]);
      }, { getRadiusKm: () => 100, extraSources: [storeExtra] }).show(book());
      await delay();

      assert.equal(calls, 2);
      assert.deepEqual(
        list.querySelectorAll(".where-place-name").map((node) => node.textContent),
        fails ? ["ספרייה"] : ["ספרייה", "חנות בדויה"],
      );
      assert.equal(list.querySelector(".where-empty"), null);
    }
  });

  it("makes no call when neither TLV nor an extra source is in range", async () => {
    const { section, list } = fixture();
    let calls = 0;
    controller(section, async () => { calls += 1; return ok([]); }, {
      coverage: [[320000, 348000]],
      getLocation: () => ({ label: "מקום בדוי", lat: 30, lng: 35 }),
      extraSources: [storeExtra],
    }).show(book());
    await delay();
    assert.equal(list.querySelector(".where-empty").textContent, `↑${noneCheckableText(20)}${sellersSuffix}`);
    assert.equal(calls, 0);
  });

  it("keeps the section after the metadata in the shared card", () => {
    const html = readFileSync(new URL("../../public/index.html", import.meta.url), "utf8");
    assert.ok(html.indexOf('class="bk-meta"') < html.indexOf('class="bk-where"'));
  });

  const bookstoreExtras = [
    { name: "where-to-get", body: { source: "simania-stores" }, points: [[328154, 349766]] },
    { name: "where-to-get", body: { source: "booksefer" }, points: [[328172, 350022]] },
  ];

  it("calls simania-stores and booksefer when in range and renders store places with website links", async () => {
    const { section, list } = fixture();
    const bodies = [];
    controller(section, async (_name, body) => {
      bodies.push(body);
      if (body.source === "simania-stores") {
        return {
          source: "simania-stores",
          status: "ok",
          places: [place("חנות א", {
            type: "store",
            lat: 32.8154,
            lng: 34.9766,
            website: "https://example.test/simania-store",
          })],
        };
      }
      return {
        source: "booksefer",
        status: "ok",
        places: [place("חנות ב", {
          type: "store",
          lat: 32.8172,
          lng: 35.0022,
          website: "https://example.test/booksefer-item",
        })],
      };
    }, { getLocation: inHaifa, extraSources: bookstoreExtras }).show(book());
    await delay();

    assert.deepEqual(bodies, [
      { simania_id: 1, source: "simania-stores" },
      { simania_id: 1, source: "booksefer" },
    ]);
    const cards = list.querySelectorAll(".where-place");
    assert.equal(cards.length, 2);
    assert.deepEqual(cards.map((card) => card.querySelector(".where-type").textContent), ["חנות", "חנות"]);
    assert.deepEqual(
      cards.map((card) => card.querySelector('[aria-label="אתר"]').href).sort(),
      ["https://example.test/booksefer-item", "https://example.test/simania-store"],
    );
  });

  it("renders booksefer while simania-stores stays pending and gives up honestly", async () => {
    const { section, list } = fixture();
    let simaniaCalls = 0;
    controller(section, async (_name, body) => {
      if (body.source === "simania-stores") {
        simaniaCalls += 1;
        return pending("simania-stores");
      }
      return {
        source: "booksefer",
        status: "ok",
        places: [place("חנות ב", {
          type: "store",
          lat: 32.8172,
          lng: 35.0022,
          website: "https://example.test/booksefer-item",
        })],
      };
    }, {
      getLocation: inHaifa,
      extraSources: bookstoreExtras,
      pendingDelaysMs: [1, 1],
    }).show(book());

    await delay(1);
    assert.equal(list.querySelector(".where-place-name").textContent, "חנות ב");
    assert.equal(list.querySelectorAll(".where-skeleton").length, 1);

    await delay(15);
    assert.equal(simaniaCalls, 3);
    assert.equal(list.querySelectorAll(".where-skeleton").length, 0);
    assert.equal(list.querySelector(".where-place-name").textContent, "חנות ב");
    assert.equal(list.querySelector(".where-empty"), null);
  });
});
