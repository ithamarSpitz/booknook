import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { editionAwaitingResolve, rowToBookCard } from "../../public/js/data.js";
import { bookTile } from "../../public/js/library.js";
import { linkSourceFromAuthorMatch } from "../../public/js/recs.js";

describe("unlinked resolve_status readers", () => {
  const baseRow = {
    simania_id: 11,
    shelf_id: "s1",
    position: 0,
    shelf_name: "מדף",
    shelf_kind: "reading",
    editions: {
      title: "כותרת",
      author: "מחבר",
      work_id: null,
      resolve_status: "not_found",
    },
  };

  it("renders an unlinked card like a no-work card", () => {
    const notFound = rowToBookCard(baseRow);
    const unlinked = rowToBookCard({
      ...baseRow,
      editions: { ...baseRow.editions, resolve_status: "unlinked" },
    });
    assert.equal(editionAwaitingResolve(notFound), false);
    assert.equal(editionAwaitingResolve(unlinked), false);
    assert.equal(bookTile(notFound), bookTile(unlinked));
  });

  it("treats an unknown resolve status like no work", () => {
    const card = rowToBookCard({
      ...baseRow,
      editions: { ...baseRow.editions, resolve_status: "future_status" },
    });
    assert.equal(editionAwaitingResolve(card), false);
    assert.doesNotThrow(() => linkSourceFromAuthorMatch(card.resolve_status));
    assert.equal(linkSourceFromAuthorMatch(card.resolve_status), null);
  });
});

describe("relink workflow", () => {
  it("is dry-only and documents the read-only DB credential migration", () => {
    const text = readFileSync(".github/workflows/relink.yml", "utf8");
    assert.equal(text.includes("RELINK_MODE"), false);
    assert.equal(text.includes("RELINK_DB_"), false);
    assert.equal(text.includes("--mode live"), false);
    assert.match(text, /read-only role once that role's password is set/i);
  });
});