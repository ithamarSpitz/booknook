import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  normalizePlaceName,
  searchLocalities,
  skeleton,
} from "../../public/js/locality-search.js";

const list = [
  ["איילון", 321234, 349876],
  ["מורן", 322000, 350000],
  ["גבעת-אור", 323000, 351000],
  ["מצפה אבי\"ב", 324000, 352000],
  ["גבעת כרמים", 325000, 353000],
];

describe("locality search", () => {
  it("requires two normalized letters", () => {
    assert.deepEqual(searchLocalities("א", list), []);
    assert.deepEqual(searchLocalities("א-", list), []);
  });

  it("matches male and deficient spelling variants", () => {
    assert.equal(searchLocalities("אילון", list)[0].label, "איילון");
    assert.equal(searchLocalities("מרן", list)[0].label, "מורן");
    assert.equal(skeleton("איילון"), skeleton("אילון"));
  });

  it("matches hyphens, spaces, quotes, and final letters", () => {
    assert.equal(searchLocalities("גבעת אור", list)[0].label, "גבעת-אור");
    assert.equal(searchLocalities("מצפה אביב", list)[0].label, "מצפה אבי\"ב");
    assert.equal(searchLocalities("כרם", list)[0].label, "גבעת כרמים");
    assert.equal(normalizePlaceName("כָּרֶם"), "כרמ");
  });

  it("matches a multi-word query that starts at a word inside the name", () => {
    const names = [
      ["אלפא-גבעת בדויה", 320000, 340000],
      ["גבעת בדה", 320001, 340001],
    ];
    const labels = (query) => searchLocalities(query, names).map(({ label }) => label);
    // Tier 2 outranks the shorter tier 3 name.
    assert.deepEqual(labels("גבעת בדויה"), ["אלפא-גבעת בדויה", "גבעת בדה"]);
    // Tier 4 ranks after the tier 3 name.
    assert.deepEqual(labels("גיבעת בדויה"), ["גבעת בדה", "אלפא-גבעת בדויה"]);
    assert.deepEqual(labels("בעת בדויה"), []);
  });

  it("skips skeleton tiers when the query skeleton is empty", () => {
    assert.deepEqual(searchLocalities("וי", list), []);
    assert.deepEqual(
      searchLocalities("וי", [...list, ["אלפא ויבדוי", 320000, 340000]]).map(({ label }) => label),
      ["אלפא ויבדוי"],
    );
  });

  it("orders tiers before name length and applies the limit", () => {
    const tiered = [
      ["נחל", 320000, 340000],
      ["נחלון", 320001, 340001],
      ["גבעת נחל", 320002, 340002],
      ["ניחלון", 320003, 340003],
      ["גבעת ניחל", 320004, 340004],
    ];
    assert.deepEqual(searchLocalities("נחל", tiered).map(({ label }) => label), [
      "נחל",
      "נחלון",
      "גבעת נחל",
      "ניחלון",
      "גבעת ניחל",
    ]);
    const many = Array.from({ length: 10 }, (_, index) => [
      `אביב ${index}`,
      320000 + index,
      340000 + index,
    ]);
    assert.equal(searchLocalities("אב", many).length, 8);
  });
});
