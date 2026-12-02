import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { loadGenreShelves, mapGenreRows } from "../../public/js/data.js";
import {
  addBookRequestForRecommendation,
  loadStoredRecommendations,
  mapStoredRecommendationRow,
  openRecommendationCard,
} from "../../public/js/recs.js";

const ROW_WORK = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const OTHER_WORK = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";

const work = {
  hardcover_id: 9001,
  original_title: "Work title",
  original_authors: ["Author One"],
  hardcover_cover_url: "https://work/cover",
};

function genreRow(overrides = {}) {
  return {
    genre_key: "g1",
    genre: "Genre",
    shelf_position: 0,
    position: 0,
    work_id: ROW_WORK,
    simania_id: 101,
    because: [],
    works: work,
    editions: { title: "Edition title", author: "Edition author", cover_url: "https://ed/cover", work_id: ROW_WORK },
    ...overrides,
  };
}

function recRow(overrides = {}) {
  return {
    work_id: ROW_WORK,
    simania_id: 101,
    score: 1,
    because: [],
    shared_tags: [],
    dismissed: false,
    generated_at: "2026-01-01T00:00:00Z",
    works: work,
    editions: { title: "Edition title", author: "Edition author", cover_url: "https://ed/cover", work_id: ROW_WORK },
    ...overrides,
  };
}

function staleEdition(workId) {
  return { title: "Edition title", author: "Edition author", cover_url: "https://ed/cover", work_id: workId };
}

function minimalOverlay() {
  return {
    querySelector: () => null,
    addEventListener: () => {},
  };
}

function openDeps(calls, opened) {
  return {
    api: {
      callFunction: async (name, body) => {
        calls.push([name, body]);
        return {};
      },
      getClient: () => null,
    },
    getLibrary: () => ({ shelves: [] }),
    showToast: () => {},
    card: {
      open: (book) => {
        opened.book = book;
      },
      close: () => {},
    },
    onDismissed: () => {},
    onAdded: async () => {},
    restorePrevious: () => {},
    beginSession: () => {},
    isCurrent: () => true,
  };
}

function stubClient(tableHandlers, selects) {
  return {
    from(table) {
      const query = {
        select(sel) {
          selects.push({ table, sel });
          return query;
        },
        eq() {
          return query;
        },
        order() {
          return query;
        },
        in() {
          return query;
        },
        then(onFulfilled, onRejected) {
          const handler = tableHandlers[table] ?? (() => ({ data: [], error: null }));
          return Promise.resolve(handler()).then(onFulfilled, onRejected);
        },
      };
      return query;
    },
  };
}

describe("stale stored edition pairings", () => {
  describe("supabase selects include edition work_id", () => {
    it("loadStoredRecommendations selects work_id inside editions(...)", async () => {
      const selects = [];
      const client = stubClient(
        {
          recommendations: () => ({ data: [], error: null }),
        },
        selects,
      );
      await loadStoredRecommendations(client);
      const recSelect = selects.find((entry) => entry.table === "recommendations");
      assert.ok(recSelect);
      assert.match(recSelect.sel, /editions\s*\([^)]*work_id/s);
    });

    it("loadGenreShelves selects work_id inside editions(...)", async () => {
      const selects = [];
      const client = stubClient(
        {
          genre_recommendations: () => ({ data: [], error: null }),
          shelf_books: () => ({ data: [], error: null }),
          genre_preferences: () => ({ data: [], error: null }),
        },
        selects,
      );
      await loadGenreShelves(client);
      const genreSelect = selects.find(
        (entry) => entry.table === "genre_recommendations",
      );
      assert.ok(genreSelect);
      assert.match(genreSelect.sel, /editions\s*\([^)]*work_id/s);
    });
  });
  describe("genre shelves", () => {
    it("shows Hebrew edition when edition work_id matches the row", () => {
      const book = mapGenreRows([genreRow()], new Map())[0].books[0];
      assert.equal(book.english_only, false);
      assert.equal(book.simania_id, 101);
      assert.equal(book.title, "Edition title");
      assert.equal(book.author, "Edition author");
      assert.equal(book.cover_url, "https://ed/cover");
    });

    it("renders english-only when edition work_id is null", () => {
      const book = mapGenreRows([
        genreRow({ editions: staleEdition(null) }),
      ], new Map())[0].books[0];
      assert.equal(book.english_only, true);
      assert.equal(book.simania_id, null);
      assert.equal(book.title, "Work title");
      assert.equal(book.author, "Author One");
      assert.equal(book.cover_url, "https://work/cover");
    });

    it("renders english-only when edition work_id is another work", () => {
      const book = mapGenreRows([
        genreRow({ editions: staleEdition(OTHER_WORK) }),
      ], new Map())[0].books[0];
      assert.equal(book.english_only, true);
      assert.equal(book.simania_id, null);
      assert.equal(book.title, "Work title");
    });

    it("leaves simania_id null rows unchanged", () => {
      const book = mapGenreRows([
        genreRow({ simania_id: null, editions: null }),
      ], new Map())[0].books[0];
      assert.equal(book.english_only, true);
      assert.equal(book.title, "Work title");
      assert.equal(book.simania_id, null);
    });

    it("treats missing edition work_id key as unknown (not stale)", () => {
      const book = mapGenreRows([
        genreRow({ editions: { title: "Edition title", author: "Edition author", cover_url: "https://ed/cover" } }),
      ], new Map())[0].books[0];
      assert.equal(book.english_only, false);
      assert.equal(book.simania_id, 101);
      assert.equal(book.title, "Edition title");
    });
  });

  describe("stored recommendations", () => {
    it("shows Hebrew edition when edition work_id matches the row", () => {
      const card = mapStoredRecommendationRow(recRow(), new Map());
      assert.equal(card.english_only, false);
      assert.equal(card.simania_id, 101);
      assert.equal(card.title, "Edition title");
    });

    it("renders english-only when edition work_id is null", () => {
      const card = mapStoredRecommendationRow(
        recRow({ editions: staleEdition(null) }),
        new Map(),
      );
      assert.equal(card.english_only, true);
      assert.equal(card.simania_id, null);
      assert.equal(card.title, "Work title");
      assert.equal(card.author, "Author One");
    });

    it("renders english-only when edition work_id is another work", () => {
      const card = mapStoredRecommendationRow(
        recRow({ editions: staleEdition(OTHER_WORK) }),
        new Map(),
      );
      assert.equal(card.english_only, true);
      assert.equal(card.simania_id, null);
      assert.equal(card.title, "Work title");
    });

    it("leaves simania_id null rows unchanged", () => {
      const card = mapStoredRecommendationRow(
        recRow({ simania_id: null, editions: null }),
        new Map(),
      );
      assert.equal(card.english_only, true);
      assert.equal(card.simania_id, null);
      assert.equal(card.title, "Work title");
    });

    it("treats missing edition work_id key as unknown (not stale)", () => {
      const card = mapStoredRecommendationRow(
        recRow({ editions: { title: "Edition title", author: "Edition author", cover_url: "https://ed/cover" } }),
        new Map(),
      );
      assert.equal(card.english_only, false);
      assert.equal(card.simania_id, 101);
      assert.equal(card.title, "Edition title");
    });
  });

  describe("english-only open and add", () => {
    it("adds a stale genre row by hardcover_id", () => {
      const book = mapGenreRows([
        genreRow({ editions: staleEdition(null) }),
      ], new Map())[0].books[0];
      assert.deepEqual(
        addBookRequestForRecommendation({ ...book, can_add: true }, "want"),
        { hardcover_id: 9001, shelf_id: "want" },
      );
    });

    it("adds a stale stored recommendation by hardcover_id", () => {
      const card = mapStoredRecommendationRow(
        recRow({ editions: staleEdition(OTHER_WORK) }),
        new Map(),
      );
      assert.deepEqual(
        addBookRequestForRecommendation(card, "want"),
        { hardcover_id: 9001, shelf_id: "want" },
      );
    });

    it("still adds a matching pairing by simania_id", () => {
      const card = mapStoredRecommendationRow(recRow(), new Map());
      assert.deepEqual(
        addBookRequestForRecommendation(card, "want"),
        { simania_id: 101, shelf_id: "want" },
      );
    });

    it("opens a stale recommendation without the stored Hebrew edition", async () => {
      const card = mapStoredRecommendationRow(
        recRow({ editions: staleEdition(null) }),
        new Map(),
      );
      const calls = [];
      const opened = {};
      await openRecommendationCard(minimalOverlay(), card, openDeps(calls, opened));
      assert.deepEqual(calls, []);
      assert.equal(opened.book.simania_id, null);
      assert.equal(opened.book.english_edition, true);
      assert.equal(opened.book.title, "Work title");
    });

    it("opens a stale genre row as the English edition", async () => {
      const book = mapGenreRows([
        genreRow({ editions: staleEdition(OTHER_WORK) }),
      ], new Map())[0].books[0];
      const calls = [];
      const opened = {};
      await openRecommendationCard(
        minimalOverlay(),
        { ...book, can_add: true },
        openDeps(calls, opened),
        { englishDetails: true },
      );
      assert.deepEqual(calls, [["book-details", { simania_id: -9001 }]]);
    });
  });
});
