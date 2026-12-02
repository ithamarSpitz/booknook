import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  applyOptimisticBookMove,
  saveDisplayName,
  applyOptimisticDeleteShelf,
  applyOptimisticRemoveBook,
  applyOptimisticRename,
  applyOptimisticShelfMove,
  bookCountLabel,
  cloneLibrary,
  createCustomShelf,
  deleteShelf,
  libraryTitle,
  loadGenreShelves,
  loadLibrary,
  mapGenreRows,
  moveShelf,
  mapLibraryRows,
  moveBook,
  removeBook,
  renameShelf,
  rowToBookCard,
  sortByPosition,
} from "../../public/js/data.js";
import { RPCS } from "../../public/js/contract.js";

function sampleState() {
  return {
    displayName: "איתמר",
    shelves: [
      {
        id: "a",
        name: "קורא עכשיו",
        kind: "reading",
        position: 0,
        books: [
          { simania_id: 1, shelf_id: "a", shelf_name: "קורא עכשיו", shelf_kind: "reading", position: 0, title: "אחד" },
          { simania_id: 2, shelf_id: "a", shelf_name: "קורא עכשיו", shelf_kind: "reading", position: 1, title: "שני" },
        ],
      },
      { id: "b", name: "קראתי", kind: "read", position: 1, books: [] },
      { id: "c", name: "רוצה לקרוא", kind: "want", position: 2, books: [] },
      {
        id: "d",
        name: "קיץ",
        kind: "custom",
        position: 3,
        books: [{ simania_id: 9, shelf_id: "d", shelf_name: "קיץ", shelf_kind: "custom", position: 0, title: "קיץ" }],
      },
    ],
  };
}

describe("data.js helpers", () => {
  it("sortByPosition orders zero-based positions", () => {
    const sorted = sortByPosition([{ position: 2 }, { position: 0 }, { position: 1 }]);
    assert.deepEqual(sorted.map((x) => x.position), [0, 1, 2]);
  });

  it("bookCountLabel uses Hebrew copy", () => {
    assert.equal(bookCountLabel(0), "עדיין ריק");
    assert.equal(bookCountLabel(1), "ספר אחד");
    assert.equal(bookCountLabel(4), "4 ספרים");
  });

  it("libraryTitle uses display_name", () => {
    assert.equal(libraryTitle("איתמר"), "הספרייה של איתמר");
    assert.equal(libraryTitle(""), "הספרייה שלי");
    assert.equal(libraryTitle(null), "הספרייה שלי");
  });

  it("rowToBookCard maps edition join and numeric rating", () => {
    const card = rowToBookCard({
      simania_id: 7,
      shelf_id: "s",
      position: 2,
      editions: { title: "כותרת", simania_rating: "4.50", resolve_status: "wikidata" },
      shelf_name: "קראתי",
      shelf_kind: "read",
    });
    assert.equal(card.title, "כותרת");
    assert.equal(card.simania_rating, 4.5);
    assert.equal(card.resolve_status, "wikidata");
    assert.equal(card.position, 2);
  });

  it("rowToBookCard uses the first editions array element", () => {
    const card = rowToBookCard({
      simania_id: 8,
      shelf_id: "s",
      position: 0,
      editions: [{ title: "ראשון" }, { title: "שני" }],
    });
    assert.equal(card.title, "ראשון");
  });

  it("mapLibraryRows nests books under shelves and skips unknown shelves", () => {
    const shelves = [
      { id: "a", name: "קורא עכשיו", kind: "reading", position: 0 },
      { id: "b", name: "קראתי", kind: "read", position: 1 },
    ];
    const rows = [
      {
        simania_id: 1,
        shelf_id: "b",
        position: 0,
        editions: { title: "ספר", resolve_status: "pending" },
        shelf_name: "קראתי",
        shelf_kind: "read",
      },
      {
        simania_id: 2,
        shelf_id: "a",
        position: 0,
        editions: { title: "שני", resolve_status: "pending" },
        shelf_name: "קורא עכשיו",
        shelf_kind: "reading",
      },
      {
        simania_id: 3,
        shelf_id: "missing",
        position: 0,
        editions: { title: "אבוד", resolve_status: "pending" },
      },
    ];
    const mapped = mapLibraryRows(shelves, rows);
    assert.equal(mapped[0].books[0].simania_id, 2);
    assert.equal(mapped[1].books[0].title, "ספר");
    assert.equal(mapped.every((s) => s.books.every((b) => b.simania_id !== 3)), true);
  });

  it("mapGenreRows orders shelves and books and maps edition and work fallbacks", () => {
    const rows = [
      {
        genre_key: "fantasy",
        genre: "Fantasy",
        shelf_position: 1,
        position: 1,
        work_id: "work-3",
        simania_id: null,
        because: [31],
        works: {
          hardcover_id: 103,
          original_title: "English title",
          original_authors: ["First Author", "Second Author"],
          hardcover_cover_url: "work-cover-3",
        },
        editions: null,
      },
      {
        genre_key: "mystery",
        genre: "Mystery",
        shelf_position: 0,
        position: 1,
        work_id: "work-2",
        simania_id: 22,
        because: [22, 999, 11],
        works: {
          hardcover_id: 102,
          original_title: "Work title 2",
          original_authors: ["Work author 2"],
          hardcover_cover_url: "work-cover-2",
        },
        editions: { title: "Edition title 2", author: "Edition author 2", cover_url: "edition-cover-2" },
      },
      {
        genre_key: "fantasy",
        genre: "Fantasy",
        shelf_position: 1,
        position: 0,
        work_id: "work-1",
        simania_id: 11,
        because: [],
        works: {
          hardcover_id: 101,
          original_title: "Work title 1",
          original_authors: ["Work author 1"],
          hardcover_cover_url: "work-cover-1",
        },
        editions: [{ title: "Edition title 1", author: "Edition author 1", cover_url: "edition-cover-1" }],
      },
    ];

    const titles = new Map([[11, "Seed one"], [22, "Seed two"], [31, "Seed three"]]);
    const prefs = [
      { genre_key: "fantasy", label: "Fantasy", state: "pinned", pin_order: 1 },
      { genre_key: "poetry", label: "שירה", state: "pinned", pin_order: 0 },
      { genre_key: "horror", label: "Horror", state: "hidden", pin_order: null },
    ];
    const withPrefs = mapGenreRows(rows, titles, prefs);
    assert.deepEqual(
      withPrefs.map((s) => [s.genre_key, s.genre, s.pinned, s.books.length]),
      [["mystery", "Mystery", false, 1], ["fantasy", "Fantasy", true, 2], ["poetry", "שירה", true, 0]],
      "empty pinned shelf is added after the stored ones",
    );
    assert.deepEqual(mapGenreRows(rows, titles), [
      {
        genre_key: "mystery",
        genre: "Mystery",
        pinned: false,
        books: [{
          work_id: "work-2",
          hardcover_id: 102,
          simania_id: 22,
          title: "Edition title 2",
          author: "Edition author 2",
          cover_url: "edition-cover-2",
          english_only: false,
          because: [22, 999, 11],
          because_titles: ["Seed two", "Seed one"],
        }],
      },
      {
        genre_key: "fantasy",
        genre: "Fantasy",
        pinned: false,
        books: [
          {
            work_id: "work-1",
            hardcover_id: 101,
            simania_id: 11,
            title: "Edition title 1",
            author: "Edition author 1",
            cover_url: "edition-cover-1",
            english_only: false,
            because: [],
            because_titles: [],
          },
          {
            work_id: "work-3",
            hardcover_id: 103,
            simania_id: null,
            title: "English title",
            author: "First Author, Second Author",
            cover_url: "work-cover-3",
            english_only: true,
            because: [31],
            because_titles: ["Seed three"],
          },
        ],
      },
    ]);
    assert.deepEqual(mapGenreRows([]), []);
  });

  it("applyOptimisticBookMove moves and reindexes", () => {
    const state = sampleState();
    const next = applyOptimisticBookMove(state, {
      simaniaId: 1,
      fromShelfId: "a",
      toShelfId: "b",
      toPosition: 0,
    });
    assert.equal(next.shelves[0].books.length, 1);
    assert.equal(next.shelves[1].books[0].simania_id, 1);
    assert.equal(next.shelves[0].books[0].position, 0);
    assert.equal(next.shelves[1].books[0].shelf_kind, "read");
    const reverted = cloneLibrary(state);
    assert.deepEqual(reverted, state);
    assert.equal(state.shelves[0].books.length, 2);
  });

  it("applyOptimisticBookMove reorders within a shelf", () => {
    const next = applyOptimisticBookMove(sampleState(), {
      simaniaId: 1,
      fromShelfId: "a",
      toShelfId: "a",
      toPosition: 1,
    });
    assert.deepEqual(
      next.shelves[0].books.map((b) => b.simania_id),
      [2, 1],
    );
    assert.deepEqual(
      next.shelves[0].books.map((b) => b.position),
      [0, 1],
    );
  });

  it("applyOptimisticShelfMove reorders shelves", () => {
    const next = applyOptimisticShelfMove(sampleState(), { shelfId: "d", toPosition: 0 });
    assert.equal(next.shelves[0].id, "d");
    assert.equal(next.shelves[3].id, "c");
    assert.equal(next.shelves[3].position, 3);
  });

  it("applyOptimisticRemoveBook closes the gap", () => {
    const next = applyOptimisticRemoveBook(sampleState(), 1);
    assert.equal(next.shelves[0].books.length, 1);
    assert.equal(next.shelves[0].books[0].simania_id, 2);
    assert.equal(next.shelves[0].books[0].position, 0);
  });

  it("applyOptimisticDeleteShelf appends books onto want", () => {
    const next = applyOptimisticDeleteShelf(sampleState(), "d");
    assert.equal(next.shelves.some((s) => s.id === "d"), false);
    const want = next.shelves.find((s) => s.kind === "want");
    assert.equal(want.books[0].simania_id, 9);
    assert.equal(want.books[0].shelf_id, "c");
    assert.equal(next.shelves[2].position, 2);
  });

  it("applyOptimisticRename updates shelf and book labels", () => {
    const next = applyOptimisticRename(sampleState(), "d", "חורף");
    assert.equal(next.shelves[3].name, "חורף");
    assert.equal(next.shelves[3].books[0].shelf_name, "חורף");
  });
});

describe("data.js client", () => {
  it("loadGenreShelves selects genre reasons and loads their edition titles", async () => {
    const calls = [];
    const genreQuery = {
      select(columns) {
        calls.push(["select", columns]);
        return this;
      },
      order(column) {
        calls.push(["order", column]);
        if (column === "position") {
          return Promise.resolve({
            data: [{
              genre_key: "fantasy",
              genre: "Fantasy",
              shelf_position: 0,
              position: 0,
              work_id: "work-1",
              simania_id: null,
              because: [7],
              works: { hardcover_id: 1, original_title: "Title", original_authors: [], hardcover_cover_url: null },
              editions: null,
            }],
            error: null,
          });
        }
        return this;
      },
    };
    const editionsQuery = {
      select(columns) {
        calls.push(["select", columns]);
        return this;
      },
      in(column, values) {
        calls.push(["in", column, values]);
        return Promise.resolve({ data: [{ simania_id: 7, title: "Seed title" }], error: null });
      },
    };
    const prefsQuery = {
      select(columns) {
        calls.push(["select", columns]);
        return Promise.resolve({
          data: [
            { genre_key: "fantasy", label: "Fantasy", state: "pinned", pin_order: 0 },
            { genre_key: "poetry", label: "Poetry", state: "pinned", pin_order: 1 },
          ],
          error: null,
        });
      },
    };
    const client = {
      from(table) {
        calls.push(["from", table]);
        if (table === "genre_preferences") return prefsQuery;
        if (table === "shelf_books") {
          return {
            select(columns) {
              calls.push(["select", columns]);
              return Promise.resolve({ data: [], error: null });
            },
          };
        }
        return table === "genre_recommendations" ? genreQuery : editionsQuery;
      },
    };

    const shelves = await loadGenreShelves(client);
    assert.equal(shelves[0].books[0].title, "Title");
    assert.equal(shelves[0].genre_key, "fantasy");
    assert.equal(shelves[0].pinned, true);
    assert.deepEqual(shelves[0].books[0].because, [7]);
    assert.deepEqual(shelves[0].books[0].because_titles, ["Seed title"]);
    assert.deepEqual(shelves[1], { genre_key: "poetry", genre: "Poetry", pinned: true, books: [] });
    assert.deepEqual(calls, [
      ["from", "genre_recommendations"],
      ["select", `work_id, simania_id, genre_key, genre, shelf_position, position, because,
      works (hardcover_id, original_title, original_authors, hardcover_cover_url),
      editions (title, author, cover_url, work_id)`],
      ["order", "shelf_position"],
      ["order", "position"],
      ["from", "shelf_books"],
      ["select", "editions(work_id)"],
      ["from", "genre_preferences"],
      ["select", "genre_key, label, state, pin_order"],
      ["from", "editions"],
      ["select", "simania_id, title"],
      ["in", "simania_id", [7]],
    ]);
  });

  it("loadGenreShelves keeps shelves when the optional title query fails", async () => {
    const genreQuery = {
      select() { return this; },
      order(column) {
        return column === "position"
          ? Promise.resolve({
            data: [{
              genre: "Fantasy",
              shelf_position: 0,
              position: 0,
              work_id: "work-1",
              simania_id: null,
              because: [7],
              works: { hardcover_id: 1, original_title: "Title", original_authors: [], hardcover_cover_url: null },
              editions: null,
            }],
            error: null,
          })
          : this;
      },
    };
    const editionsQuery = {
      select() { return this; },
      in: async () => ({ data: null, error: new Error("denied") }),
    };
    const prefsQuery = { select: async () => ({ data: [], error: null }) };
    const client = {
      from: (table) => table === "genre_recommendations"
        ? genreQuery
        : table === "genre_preferences" ? prefsQuery : editionsQuery,
    };

    const shelves = await loadGenreShelves(client);
    assert.equal(shelves[0].books[0].title, "Title");
    assert.deepEqual(shelves[0].books[0].because, [7]);
    assert.deepEqual(shelves[0].books[0].because_titles, []);
  });

  describe("loadGenreShelves skips shelved works", () => {
    const genreRow = (workId, position) => ({
      genre_key: "fantasy",
      genre: "Fantasy",
      shelf_position: 0,
      position,
      work_id: workId,
      simania_id: null,
      because: [],
      works: { hardcover_id: position, original_title: `T-${workId}`, original_authors: [], hardcover_cover_url: null },
      editions: null,
    });
    const makeClient = (shelfResult) => {
      const genreQuery = {
        select() { return this; },
        order(column) {
          return column === "position"
            ? Promise.resolve({ data: [genreRow("w1", 0), genreRow("w2", 1)], error: null })
            : this;
        },
      };
      return {
        from: (table) => {
          if (table === "genre_recommendations") return genreQuery;
          if (table === "shelf_books") return { select: async () => shelfResult };
          return { select: async () => ({ data: [], error: null }) };
        },
      };
    };
    const titles = (shelves) => shelves.flatMap((s) => s.books.map((b) => b.title));

    it("drops genre rows whose work is on a shelf", async () => {
      const shelves = await loadGenreShelves(
        makeClient({ data: [{ editions: { work_id: "w2" } }], error: null }),
      );
      assert.deepEqual(titles(shelves), ["T-w1"]);
    });

    it("removes nothing for a shelved edition without a work", async () => {
      const shelves = await loadGenreShelves(
        makeClient({ data: [{ editions: { work_id: null } }, { editions: null }], error: null }),
      );
      assert.deepEqual(titles(shelves), ["T-w1", "T-w2"]);
    });

    it("keeps all rows when the shelf read fails", async () => {
      const shelves = await loadGenreShelves(
        makeClient({ data: null, error: new Error("denied") }),
      );
      assert.deepEqual(titles(shelves), ["T-w1", "T-w2"]);
    });
  });

  it("loadGenreShelves returns an empty optional section on query error", async () => {
    const query = {
      select() { return this; },
      order(column) {
        return column === "position"
          ? Promise.resolve({ data: null, error: new Error("denied") })
          : this;
      },
    };
    const client = { from: () => query };
    assert.deepEqual(await loadGenreShelves(client), []);
  });

  it("loadLibrary joins shelves and shelf books", async () => {
    const client = {
      from(table) {
        if (table === "profiles") {
          return {
            select() {
              return { maybeSingle: async () => ({ data: { display_name: "דנה" }, error: null }) };
            },
          };
        }
        if (table === "shelves") {
          return {
            select() {
              return {
                order: async () => ({
                  data: [{ id: "s1", name: "קורא עכשיו", kind: "reading", position: 0 }],
                  error: null,
                }),
              };
            },
          };
        }
        if (table === "shelf_books") {
          return {
            select() {
              return {
                order: async () => ({
                  data: [
                    {
                      simania_id: 9,
                      shelf_id: "s1",
                      position: 0,
                      editions: { title: "כותרת", resolve_status: "pending" },
                    },
                  ],
                  error: null,
                }),
              };
            },
          };
        }
        throw new Error(`unexpected table ${table}`);
      },
    };
    const lib = await loadLibrary(client);
    assert.equal(lib.displayName, "דנה");
    assert.equal(lib.shelves[0].books[0].title, "כותרת");
  });

  it("loadLibrary throws when the shelves query fails", async () => {
    const client = {
      from(table) {
        if (table === "profiles") {
          return {
            select() {
              return { maybeSingle: async () => ({ data: { display_name: "דנה" }, error: null }) };
            },
          };
        }
        if (table === "shelves") {
          return {
            select() {
              return { order: async () => ({ data: null, error: new Error("denied") }) };
            },
          };
        }
        if (table === "shelf_books") {
          return {
            select() {
              return { order: async () => ({ data: [], error: null }) };
            },
          };
        }
        throw new Error(`unexpected table ${table}`);
      },
    };
    await assert.rejects(() => loadLibrary(client), /denied/);
  });

  it("moveBook calls move_book RPC", async () => {
    const calls = [];
    const client = {
      rpc(name, args) {
        calls.push({ name, args });
        return Promise.resolve({ error: null });
      },
    };
    await moveBook(client, 42, "shelf", 1);
    assert.equal(calls[0].name, RPCS.MOVE_BOOK.name);
    assert.deepEqual(calls[0].args, {
      p_simania_id: 42,
      p_to_shelf: "shelf",
      p_to_position: 1,
    });
  });

  it("moveShelf calls move_shelf RPC", async () => {
    const calls = [];
    const client = {
      rpc(name, args) {
        calls.push({ name, args });
        return Promise.resolve({ error: null });
      },
    };
    await moveShelf(client, "shelf-2", 0);
    assert.equal(calls[0].name, RPCS.MOVE_SHELF.name);
    assert.deepEqual(calls[0].args, { p_shelf_id: "shelf-2", p_to_position: 0 });
  });

  it("deleteShelf and removeBook use contract RPC names", async () => {
    const calls = [];
    const client = {
      rpc(name, args) {
        calls.push({ name, args });
        return Promise.resolve({ error: null });
      },
    };
    await deleteShelf(client, "shelf-1");
    await removeBook(client, 99);
    assert.equal(calls[0].name, RPCS.DELETE_SHELF.name);
    assert.deepEqual(calls[0].args, { p_shelf_id: "shelf-1" });
    assert.equal(calls[1].name, RPCS.REMOVE_BOOK.name);
    assert.deepEqual(calls[1].args, { p_simania_id: 99 });
  });

  it("createCustomShelf inserts custom kind and user_id", async () => {
    const client = {
      auth: {
        getUser: async () => ({ data: { user: { id: "user-1" } }, error: null }),
      },
      from(table) {
        assert.equal(table, "shelves");
        return {
          insert(row) {
            assert.equal(row.kind, "custom");
            assert.equal(row.user_id, "user-1");
            return {
              select() {
                return {
                  single: async () => ({
                    data: { id: "c1", name: row.name, kind: "custom", position: 4 },
                    error: null,
                  }),
                };
              },
            };
          },
        };
      },
    };
    const shelf = await createCustomShelf(client, "קיץ");
    assert.equal(shelf.name, "קיץ");
    assert.deepEqual(shelf.books, []);
  });

  it("createCustomShelf rejects when there is no user", async () => {
    const client = {
      auth: { getUser: async () => ({ data: { user: null }, error: null }) },
    };
    await assert.rejects(() => createCustomShelf(client, "קיץ"), /צריך להתחבר/);
  });

  it("renameShelf updates custom shelves only", async () => {
    const filters = [];
    const client = {
      from() {
        return {
          update(row) {
            assert.equal(row.name, "חדש");
            return {
              eq(col, val) {
                filters.push([col, val]);
                return this;
              },
            };
          },
        };
      },
    };
    const name = await renameShelf(client, "s1", "חדש");
    assert.equal(name, "חדש");
    assert.deepEqual(filters, [
      ["id", "s1"],
      ["kind", "custom"],
    ]);
  });
});

describe("saveDisplayName", () => {
  it("updates only the caller's profile row (PostgREST rejects an unfiltered UPDATE)", async () => {
    const calls = [];
    const client = {
      auth: { getUser: async () => ({ data: { user: { id: "u1" } }, error: null }) },
      from: (table) => ({
        update: (values) => ({
          eq: async (column, value) => {
            calls.push({ table, values, column, value });
            return { error: null };
          },
        }),
      }),
    };
    await saveDisplayName(client, "איתמר");
    assert.deepEqual(calls, [{ table: "profiles", values: { display_name: "איתמר" }, column: "id", value: "u1" }]);
  });
});
