import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import {
  ALREADY_SHELVED_MESSAGE,
  MOVE_BUTTON_LABEL,
  SHOW_BUTTON_LABEL,
  moveExistingToShelf,
  openAlreadyShelvedDialog,
  showBookOnShelf,
} from "../../public/js/already-shelved.js";
import { DUPLICATE_MSG, addBookToShelf } from "../../public/js/add-book.js";
import { openRecommendationCard } from "../../public/js/recs.js";

const saved = {
  document: globalThis.document,
  matchMedia: globalThis.matchMedia,
  addEventListener: globalThis.addEventListener,
  removeEventListener: globalThis.removeEventListener,
  CustomEvent: globalThis.CustomEvent,
  IntersectionObserver: globalThis.IntersectionObserver,
  innerWidth: globalThis.innerWidth,
  innerHeight: globalThis.innerHeight,
};

afterEach(() => {
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete globalThis[key];
    else globalThis[key] = value;
  }
});

function element(tag = "div") {
  const listeners = new Map();
  const classes = new Set();
  return {
    tagName: tag.toUpperCase(),
    textContent: "",
    type: "",
    children: [],
    parentElement: null,
    removed: false,
    attributes: {},
    className: "",
    classList: {
      add: (...names) => names.forEach((name) => classes.add(name)),
      remove: (...names) => names.forEach((name) => classes.delete(name)),
      contains: (name) => classes.has(name),
    },
    setAttribute(name, value) { this.attributes[name] = String(value); },
    append(...nodes) {
      nodes.forEach((node) => {
        node.parentElement = this;
        this.children.push(node);
      });
    },
    addEventListener(type, handler, options = {}) {
      const entries = listeners.get(type) ?? [];
      entries.push({ handler, once: Boolean(options.once) });
      listeners.set(type, entries);
    },
    removeEventListener(type, handler) {
      listeners.set(type, (listeners.get(type) ?? []).filter((entry) => entry.handler !== handler));
    },
    dispatch(type, extra = {}) {
      const event = { target: this, ...extra };
      for (const entry of [...(listeners.get(type) ?? [])]) {
        entry.handler(event);
        if (entry.once) this.removeEventListener(type, entry.handler);
      }
    },
    remove() { this.removed = true; },
    focus() {},
    scrollIntoView(options) { this.scrollOptions = options; },
  };
}

function fakeDocument(tile = null) {
  const body = element("body");
  return {
    body,
    created: [],
    createElement(tag) {
      const node = element(tag);
      this.created.push(node);
      return node;
    },
    querySelector(selector) {
      this.lastSelector = selector;
      return tile;
    },
    getElementById() { return null; },
    dispatchEvent() {},
  };
}

function library() {
  return {
    displayName: "קורא בדיקה",
    shelves: [
      {
        id: "shelf-old",
        name: "מדף קודם",
        kind: "reading",
        position: 0,
        books: [{ simania_id: 701, work_id: "work-a", title: "כותרת א", shelf_id: "shelf-old", position: 0 }],
      },
      { id: "shelf-new", name: "מדף יעד", kind: "want", position: 1, books: [] },
    ],
  };
}

function ctxFor(initial = library()) {
  const box = { state: initial, toasts: [], redraws: 0 };
  return {
    box,
    api: { getClient: () => ({}) },
    getLibrary: () => box.state,
    setLibrary: (state) => { box.state = state; },
    showToast: (message) => box.toasts.push(message),
    redrawLibrary: async () => { box.redraws += 1; },
  };
}

function installDom(tile = null, reduced = false) {
  const document = fakeDocument(tile);
  globalThis.document = document;
  globalThis.matchMedia = () => ({ matches: reduced });
  globalThis.addEventListener = () => {};
  globalThis.removeEventListener = () => {};
  globalThis.CustomEvent = class { constructor(type) { this.type = type; } };
  return document;
}

async function flushMicrotasks() {
  for (let index = 0; index < 8; index += 1) await Promise.resolve();
}

function recommendationOverlay(document) {
  const overlay = element("div");
  const actions = element("div");
  const buttons = element("div");
  const moveLabel = element("label");
  const select = element("select");
  const remove = element("button");
  const notMyType = element("button");
  const text = { nodeType: 3, textContent: " העבר למדף " };
  moveLabel.childNodes = [text];
  select.value = "";
  select.options = select.children;
  select.insertBefore = (node) => {
    node.parentElement = select;
    select.children.unshift(node);
    select.options = select.children;
    select.firstChild = select.children[0];
  };
  actions.insertBefore = (node) => actions.append(node);
  overlay.ownerDocument = document;
  const selectors = new Map([
    [".bk-actions", actions],
    [".bk-buttons", buttons],
    [".bk-move", moveLabel],
    [".bk-move select", select],
    [".bk-remove", remove],
    [".bk-not-my-type", notMyType],
  ]);
  overlay.querySelector = (selector) => selectors.get(selector) ?? null;
  return { overlay, select };
}

describe("already-shelved dialog", () => {
  it("has a separate message and exactly two short actions", async () => {
    const document = installDom();
    const dialog = await openAlreadyShelvedDialog({
      targetShelfId: "shelf-new",
      existing: { simania_id: 701, shelf_id: "shelf-old" },
      ctx: ctxFor(),
    });
    const buttons = document.created.filter((node) => node.tagName === "BUTTON");
    const message = document.created.find((node) => node.className === "already-shelved-msg");
    assert.equal(dialog, document.body.children[0]);
    assert.equal(buttons.length, 2);
    assert.deepEqual(buttons.map((button) => button.textContent), [SHOW_BUTTON_LABEL, MOVE_BUTTON_LABEL]);
    assert.ok(buttons.every((button) => button.textContent.split(/\s+/).length <= 3));
    assert.match(message.textContent, /כבר נמצא על/);
    assert.ok(buttons.every((button) => !button.textContent.includes(ALREADY_SHELVED_MESSAGE)));
  });

});

describe("show existing book", () => {
  it("waits for at least 90% visibility and keeps the highlight for at least 700ms", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: 1000 });
    let left = -20;
    const row = element();
    row.getBoundingClientRect = () => ({ top: 0, right: 100, bottom: 100, left: 0, width: 100, height: 100 });
    const tile = element();
    tile.parentElement = row;
    tile.closest = () => row;
    tile.getBoundingClientRect = () => ({ top: 0, right: left + 100, bottom: 100, left, width: 100, height: 100 });
    installDom(tile);
    globalThis.innerWidth = 100;
    globalThis.innerHeight = 100;

    const shown = showBookOnShelf(ctxFor(), { simaniaId: 701, shelfId: "shelf-old" });
    await flushMicrotasks();
    t.mock.timers.tick(25);
    await flushMicrotasks();
    assert.equal(tile.classList.contains("found-flash"), false);
    left = 0;
    t.mock.timers.tick(25);
    await flushMicrotasks();
    assert.equal(tile.classList.contains("found-flash"), true);
    const highlightedAt = Date.now();
    tile.dispatch("animationend");
    t.mock.timers.tick(699);
    assert.equal(tile.classList.contains("found-flash"), true);
    t.mock.timers.tick(11);
    assert.equal(await shown, true);
    assert.ok(Date.now() - highlightedAt >= 700);
  });

  it("falls back with at least 700ms remaining inside the two-second budget", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: 2000 });
    const row = element();
    row.getBoundingClientRect = () => ({ top: 0, right: 100, bottom: 100, left: 0, width: 100, height: 100 });
    const tile = element();
    tile.parentElement = row;
    tile.closest = () => row;
    tile.getBoundingClientRect = () => ({ top: 0, right: 200, bottom: 100, left: 100, width: 100, height: 100 });
    installDom(tile);
    globalThis.innerWidth = 100;
    globalThis.innerHeight = 100;
    const startedAt = Date.now();

    const shown = showBookOnShelf(ctxFor(), { simaniaId: 701, shelfId: "shelf-old" });
    await flushMicrotasks();
    t.mock.timers.tick(1259);
    await flushMicrotasks();
    assert.equal(tile.classList.contains("found-flash"), false);
    t.mock.timers.tick(1);
    await flushMicrotasks();
    assert.equal(tile.classList.contains("found-flash"), true);
    const highlightedAt = Date.now();
    t.mock.timers.tick(710);
    assert.equal(await shown, true);
    assert.ok(Date.now() - highlightedAt >= 700);
    assert.ok(Date.now() - startedAt <= 2000);
  });

  it("highlights immediately after an instant reduced-motion scroll is in view", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: 3000 });
    let left = 100;
    const row = element();
    row.getBoundingClientRect = () => ({ top: 0, right: 100, bottom: 100, left: 0, width: 100, height: 100 });
    const tile = element();
    tile.parentElement = row;
    tile.closest = () => row;
    tile.getBoundingClientRect = () => ({ top: 0, right: left + 100, bottom: 100, left, width: 100, height: 100 });
    tile.scrollIntoView = (options) => { tile.scrollOptions = options; left = 0; };
    installDom(tile, true);
    globalThis.innerWidth = 100;
    globalThis.innerHeight = 100;

    const shown = showBookOnShelf(ctxFor(), { simaniaId: 701, shelfId: "shelf-old" });
    await flushMicrotasks();
    assert.equal(tile.classList.contains("found-flash"), true);
    assert.equal(tile.scrollOptions.behavior, "auto");
    t.mock.timers.tick(710);
    assert.equal(await shown, true);
  });

  it("scrolls inline nearest, highlights, then removes the highlight", async () => {
    const tile = element();
    installDom(tile);
    const shown = showBookOnShelf(ctxFor(), { simaniaId: 701, shelfId: "shelf-old" });
    setTimeout(() => tile.dispatch("animationend"), 5);
    assert.equal(await shown, true);
    assert.deepEqual(tile.scrollOptions, { block: "center", inline: "nearest", behavior: "smooth" });
    assert.equal(tile.classList.contains("found-flash"), false);
  });

  it("uses automatic scrolling under reduced motion", async () => {
    const tile = element();
    installDom(tile, true);
    const shown = showBookOnShelf(ctxFor(), { simaniaId: 701, shelfId: "shelf-old" });
    setTimeout(() => tile.dispatch("animationend"), 5);
    await shown;
    assert.equal(tile.scrollOptions.behavior, "auto");
  });

  it("reloads stale state and reveals the exact server shelf and edition", async () => {
    const serverTile = element();
    const document = installDom(null);
    const stale = library();
    stale.shelves[0].books[0].simania_id = 799;
    const ctx = ctxFor(stale);
    let reloads = 0;
    ctx.reloadLibrary = async () => {
      reloads += 1;
      ctx.setLibrary({
        ...library(),
        shelves: [
          { id: "shelf-server", name: "מדף שרת", kind: "reading", position: 0, books: [
            { ...library().shelves[0].books[0], simania_id: 701, shelf_id: "shelf-server" },
          ] },
          library().shelves[1],
        ],
      });
      document.querySelector = (selector) => selector.includes("shelf-server") && selector.includes("701")
        ? serverTile
        : null;
    };
    const reveal = showBookOnShelf(ctx, { simaniaId: 701, shelfId: "shelf-server" });
    while (!serverTile.classList.contains("found-flash")) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    assert.equal(reloads, 1);
    assert.deepEqual(serverTile.scrollOptions, { block: "center", inline: "nearest", behavior: "smooth" });
    assert.equal(serverTile.classList.contains("found-flash"), true);
    serverTile.dispatch("animationend");
    assert.equal(await reveal, true);
  });

  it("does not reload when the exact server copy is already local", async () => {
    const tile = element();
    installDom(tile);
    const ctx = ctxFor();
    let reloads = 0;
    ctx.reloadLibrary = async () => { reloads += 1; };
    const reveal = showBookOnShelf(ctx, { simaniaId: 701, shelfId: "shelf-old" });
    setTimeout(() => tile.dispatch("animationend"), 5);
    assert.equal(await reveal, true);
    assert.equal(reloads, 0);
  });

  it("handles a reload failure quietly without attempting a reveal", async () => {
    const tile = element();
    installDom(tile);
    const stale = library();
    stale.shelves[0].books = [];
    const ctx = ctxFor(stale);
    let reloads = 0;
    ctx.reloadLibrary = async () => {
      reloads += 1;
      throw new Error("reload failed");
    };
    assert.equal(await showBookOnShelf(ctx, { simaniaId: 701, shelfId: "shelf-old" }), false);
    assert.equal(reloads, 1);
    assert.equal(tile.scrollOptions, undefined);
    assert.deepEqual(ctx.box.toasts, ["הספר כבר בספרייה שלך"]);
  });
});

describe("reveal across asynchronous library rendering", () => {
  it("uses the route fetch as the only refresh for a stale off-library reveal", async () => {
    const serverTile = element();
    const document = installDom(null);
    const root = { hidden: true, dataset: { libraryMountVersion: "1" } };
    document.getElementById = () => root;
    const stale = library();
    stale.shelves[0].books[0].simania_id = 799;
    const ctx = ctxFor(stale);
    let routeFetches = 0;
    let explicitReloads = 0;
    ctx.reloadLibrary = async () => { explicitReloads += 1; };
    ctx.router = {
      current: () => "#recs",
      go: () => {
        root.hidden = false;
        setTimeout(() => {
          routeFetches += 1;
          ctx.setLibrary({
            ...library(),
            shelves: [
              { id: "shelf-server", name: "מדף שרת", kind: "reading", position: 0, books: [
                { ...library().shelves[0].books[0], simania_id: 701, shelf_id: "shelf-server" },
              ] },
              library().shelves[1],
            ],
          });
          document.querySelector = (selector) => selector.includes("shelf-server") && selector.includes("701")
            ? serverTile
            : null;
          root.dataset.libraryMountVersion = "2";
        }, 100);
      },
    };

    const reveal = showBookOnShelf(ctx, { simaniaId: 701, shelfId: "shelf-server" });
    while (!serverTile.classList.contains("found-flash")) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    assert.equal(routeFetches, 1);
    assert.equal(explicitReloads, 0);
    assert.deepEqual(serverTile.scrollOptions, { block: "center", inline: "nearest", behavior: "smooth" });
    serverTile.dispatch("animationend");
    assert.equal(await reveal, true);
  });

  it("waits for the post-refresh mount instead of revealing a visible stale tile", async () => {
    const stale = element();
    const finalTile = element();
    const document = installDom(stale);
    const root = { hidden: true, dataset: { libraryMountVersion: "1" } };
    document.getElementById = () => root;
    const ctx = ctxFor();
    ctx.router = {
      current: () => "#recs",
      go: () => {
        root.hidden = false;
        setTimeout(() => {
          document.querySelector = () => finalTile;
          root.dataset.libraryMountVersion = "2";
        }, 100);
      },
    };
    const start = performance.now();
    assert.equal(await showBookOnShelf(ctx, { simaniaId: 701, shelfId: "shelf-old" }), true);
    assert.equal(stale.scrollOptions, undefined);
    assert.equal(ctx.box.redraws, 0);
    assert.equal(finalTile.scrollOptions.inline, "nearest");
    assert.equal(finalTile.classList.contains("found-flash"), false);
    assert.ok(performance.now() - start < 2000);
  });

  it("transfers the highlight and scroll to a replacement without extending the deadline", async () => {
    const original = element();
    const replacement = element();
    const document = installDom(original);
    const start = performance.now();
    const shown = showBookOnShelf(ctxFor(), { simaniaId: 701, shelfId: "shelf-old" });
    setTimeout(() => { document.querySelector = () => replacement; }, 300);
    assert.equal(await shown, true);
    assert.equal(replacement.scrollOptions.behavior, "auto");
    assert.equal(original.classList.contains("found-flash"), false);
    assert.equal(replacement.classList.contains("found-flash"), false);
    assert.ok(performance.now() - start < 1500);
  });

  it("overrides inherited smooth scrolling under reduced motion and restores the style", async () => {
    const tile = element();
    const row = { style: { scrollBehavior: "smooth" }, parentElement: null };
    tile.parentElement = row;
    tile.scrollIntoView = (options) => {
      assert.equal(options.behavior, "auto");
      assert.equal(row.style.scrollBehavior, "auto");
    };
    installDom(tile, true);
    const shown = showBookOnShelf(ctxFor(), { simaniaId: 701, shelfId: "shelf-old" });
    setTimeout(() => tile.dispatch("animationend"), 5);
    assert.equal(await shown, true);
    assert.equal(row.style.scrollBehavior, "smooth");
  });

  it("bounds a stalled redraw and never highlights after its late completion", async () => {
    const tile = element();
    installDom(tile);
    const ctx = ctxFor();
    let complete;
    ctx.redrawLibrary = () => new Promise((resolve) => { complete = resolve; });
    const start = performance.now();
    assert.equal(await showBookOnShelf(ctx, { simaniaId: 701, shelfId: "shelf-old" }), false);
    assert.ok(performance.now() - start < 1000);
    complete();
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(tile.scrollOptions, undefined);
  });

  it("bounds navigation when the library becomes visible but never finishes mounting", async () => {
    const tile = element();
    const document = installDom(tile);
    const root = { hidden: true, dataset: { libraryMountVersion: "1" } };
    document.getElementById = () => root;
    const ctx = ctxFor();
    ctx.router = { current: () => "#search", go: () => { root.hidden = false; } };
    const start = performance.now();
    assert.equal(await showBookOnShelf(ctx, { simaniaId: 701, shelfId: "shelf-old" }), false);
    assert.ok(performance.now() - start < 1000);
    assert.equal(tile.scrollOptions, undefined);
  });
});

describe("move existing book", () => {
  it("moves optimistically to the first position and calls the exact edition", async () => {
    installDom();
    const ctx = ctxFor();
    const calls = [];
    ctx.data = { moveBook: async (_client, ...args) => calls.push(args) };
    assert.equal(await moveExistingToShelf(ctx, { simania_id: 701, shelf_id: "shelf-old" }, "shelf-new"), true);
    assert.deepEqual(calls, [[701, "shelf-new", 0]]);
    assert.equal(ctx.getLibrary().shelves[1].books[0].simania_id, 701);
  });

  it("reloads a different local edition and moves only the server edition optimistically", async () => {
    installDom();
    const stale = library();
    stale.shelves[0].books[0] = {
      ...stale.shelves[0].books[0],
      simania_id: 799,
      work_id: "work-a",
    };
    const ctx = ctxFor(stale);
    const calls = [];
    ctx.data = { moveBook: async (_client, ...args) => calls.push(args) };
    let reloads = 0;
    ctx.reloadLibrary = async () => {
      reloads += 1;
      const fresh = library();
      fresh.shelves[0].books[0] = {
        ...fresh.shelves[0].books[0],
        simania_id: 701,
        work_id: "work-a",
      };
      ctx.setLibrary(fresh);
    };
    assert.equal(
      await moveExistingToShelf(
        ctx,
        { simania_id: 701, shelf_id: "shelf-old" },
        "shelf-new",
      ),
      true,
    );
    assert.equal(reloads, 1);
    assert.deepEqual(calls, [[701, "shelf-new", 0]]);
    assert.equal(ctx.getLibrary().shelves[1].books[0].simania_id, 701);
    const workCopies = ctx.getLibrary().shelves
      .flatMap((shelf) => shelf.books)
      .filter((book) => book.work_id === "work-a");
    assert.deepEqual(workCopies.map((book) => book.simania_id), [701]);
  });

  it("moves the server edition and refreshes after success when reload still cannot find it", async () => {
    installDom();
    const stale = library();
    stale.shelves[0].books[0].simania_id = 799;
    const ctx = ctxFor(stale);
    const calls = [];
    let reloads = 0;
    ctx.data = { moveBook: async (_client, ...args) => calls.push(args) };
    ctx.reloadLibrary = async () => { reloads += 1; };
    assert.equal(await moveExistingToShelf(
      ctx,
      { simania_id: 701, shelf_id: "shelf-old" },
      "shelf-new",
    ), true);
    assert.deepEqual(calls, [[701, "shelf-new", 0]]);
    assert.equal(reloads, 2);
  });

  it("restores the snapshot and reports a move failure", async () => {
    installDom();
    const ctx = ctxFor();
    const before = ctx.getLibrary();
    ctx.data = { moveBook: async () => { throw new Error("שגיאת העברה"); } };
    assert.equal(await moveExistingToShelf(ctx, { simania_id: 701, shelf_id: "shelf-old" }, "shelf-new"), false);
    assert.deepEqual(ctx.getLibrary(), before);
    assert.deepEqual(ctx.box.toasts, ["שגיאת העברה"]);
  });
});

describe("duplicate location fallbacks", () => {
  it("skips the dialog and reveals directly on the same shelf", async () => {
    const tile = element();
    const document = installDom(tile);
    const ctx = ctxFor();
    const action = openAlreadyShelvedDialog({
      targetShelfId: "shelf-old",
      existing: { simania_id: 701, shelf_id: "shelf-old" },
      ctx,
    });
    setTimeout(() => tile.dispatch("animationend"), 5);
    await action;
    assert.equal(document.created.length, 0);
    assert.deepEqual(ctx.box.toasts, ["הספר כבר על המדף הזה"]);
  });

  it("reloads once and shows only a quiet line when no copy is found", async () => {
    installDom();
    const ctx = ctxFor({ displayName: "קורא בדיקה", shelves: [] });
    let reloads = 0;
    ctx.reloadLibrary = async () => { reloads += 1; };
    const dialog = await openAlreadyShelvedDialog({
      targetShelfId: "shelf-new",
      existing: null,
      requested: { simania_id: 701, work_id: "work-a" },
      ctx,
    });
    assert.equal(dialog, null);
    assert.equal(reloads, 1);
    assert.deepEqual(ctx.box.toasts, ["הספר כבר בספרייה שלך"]);
  });

  it("the search add conflict opens the flow without the old error toast", async () => {
    const document = installDom();
    const ctx = ctxFor();
    await addBookToShelf(
      { simania_id: 701, work_id: "work-a", title: "כותרת א", author: null, year: null, cover_url: null },
      "shelf-new",
      {
        ctx,
        add: async () => {
          const error = new Error("server duplicate");
          error.status = 409;
          error.existing = { simania_id: 701, shelf_id: "shelf-old" };
          throw error;
        },
      },
    );
    assert.equal(document.created.filter((node) => node.tagName === "BUTTON").length, 2);
    assert.equal(ctx.box.toasts.includes(DUPLICATE_MSG), false);
    assert.equal(ctx.box.toasts.includes("server duplicate"), false);
  });

  it("the recommendation conflict opens the flow with the server location and no toast", async () => {
    const document = installDom();
    const { overlay, select } = recommendationOverlay(document);
    const ctx = ctxFor();
    let closes = 0;
    await openRecommendationCard(overlay, {
      work_id: "work-rec",
      simania_id: 701,
      title: "כותרת מומצאת",
      author: null,
      cover_url: null,
      english_only: false,
      can_add: true,
    }, {
      ...ctx,
      api: {
        getClient: () => ({}),
        callFunction: async (name) => {
          if (name === "book-details") return { book: { simania_id: 701, title: "כותרת מומצאת" } };
          const error = new Error("server duplicate");
          error.status = 409;
          error.existing = { simania_id: 701, shelf_id: "shelf-old" };
          throw error;
        },
      },
      card: { open() {}, close() { closes += 1; } },
      restorePrevious() {},
      beginSession() {},
      isCurrent: () => true,
      onDismissed() {},
      onAdded: async () => {},
    });
    select.value = "shelf-new";
    overlay.dispatch("change", { target: select, stopImmediatePropagation() {} });
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(closes, 1);
    assert.equal(document.created.filter((node) => node.tagName === "BUTTON").length, 2);
    assert.deepEqual(ctx.box.toasts, []);
  });

  it("a stale recommendation conflict does not open a dialog", async () => {
    const document = installDom();
    const { overlay, select } = recommendationOverlay(document);
    let current = true;
    let rejectAdd;
    const addResult = new Promise((_, reject) => { rejectAdd = reject; });
    await openRecommendationCard(overlay, {
      work_id: "work-stale",
      simania_id: 701,
      title: "כותרת מומצאת",
      author: null,
      cover_url: null,
      english_only: false,
      can_add: true,
    }, {
      api: {
        getClient: () => ({}),
        callFunction: async (name) => name === "book-details"
          ? { book: { simania_id: 701, title: "כותרת מומצאת" } }
          : addResult,
      },
      getLibrary: () => library(),
      showToast() {},
      card: { open() {}, close() {} },
      restorePrevious() {},
      beginSession() {},
      isCurrent: () => current,
      onDismissed() {},
      onAdded: async () => {},
    });
    select.value = "shelf-new";
    overlay.dispatch("change", { target: select, stopImmediatePropagation() {} });
    current = false;
    const error = new Error("server duplicate");
    error.status = 409;
    error.existing = { simania_id: 701, shelf_id: "shelf-old" };
    rejectAdd(error);
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(document.created.filter((node) => node.tagName === "BUTTON").length, 0);
  });
});
