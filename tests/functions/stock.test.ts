import { assert, assertEquals } from "jsr:@std/assert@1";
import {
  authorKey,
  authorSearchWord,
  inStockCodes,
  matchesBook,
  normTitle,
  placesFor,
} from "../../supabase/functions/_shared/stock.ts";
import { TLV_LIBRARIES } from "../../supabase/functions/_shared/tlv-libraries.ts";

const doc = (
  title: string,
  author: string,
  holdings: Array<Record<string, string>> = [],
) => ({
  pnx: { display: { title: [title], creator: [author], contributor: [] } },
  delivery: { holding: holdings },
});

Deno.test("normTitle removes Hebrew points, subtitle, and statement", () => {
  assertEquals(normTitle("סֵפֶר לדוגמה : כותרת משנה / מאת מישהי"), "ספר לדוגמה");
  assertEquals(normTitle("ספר לדוגמה / הצהרת אחריות"), "ספר לדוגמה");
});

Deno.test("matchesBook requires the exact normalized title and matching author", () => {
  const book = { title: "ספר לדוגמה", author: "נועה בדויה" };
  assert(matchesBook(doc("ספר לדוגמה", "בדויה, נועה"), book));
  assertEquals(matchesBook(doc("ספר לדוגמה", "אחרת, רינה"), book), false);
  assertEquals(matchesBook(doc("תרגום שונה", "בדויה, נועה"), book), false);
  assertEquals(
    matchesBook(doc("ספר לדוגמה", "12"), { ...book, author: "נועה 12" }),
    false,
  );
});

Deno.test("inStockCodes keeps only borrowable available holdings", () => {
  const holdings = [
    {
      libraryCode: "SZ",
      availabilityStatus: "available",
      subLocation: "השאלה",
    },
    {
      libraryCode: "ST",
      availabilityStatus: "unavailable",
      subLocation: "השאלה",
    },
    {
      libraryCode: "BB",
      availabilityStatus: "check_holdings",
      subLocation: "השאלה",
    },
    { libraryCode: "BZ", availabilityStatus: "available", subLocation: "מחסן" },
    {
      libraryCode: "BD",
      availabilityStatus: "available",
      subLocation: "אולם עיון",
    },
    {
      libraryCode: "YL",
      availabilityStatus: "available",
      subLocation: "השאלה שמור",
    },
  ];
  assertEquals(
    [...inStockCodes([doc("ספר לדוגמה", "בדויה, נועה", holdings)], {
      title: "ספר לדוגמה",
      author: "נועה בדויה",
    })],
    ["SZ"],
  );
});

Deno.test("placesFor preserves table order, skips unknown codes, and table data is usable", () => {
  const selected = new Set([
    TLV_LIBRARIES[2].code,
    "NOT-A-BRANCH",
    TLV_LIBRARIES[0].code,
  ]);
  assertEquals(placesFor(selected).map((place) => place.code), [
    TLV_LIBRARIES[0].code,
    TLV_LIBRARIES[2].code,
  ]);
  for (const place of TLV_LIBRARIES) {
    assert(place.code && place.name && place.address && place.website);
    assert(Number.isFinite(place.lat) && Number.isFinite(place.lng));
    assert(
      place.lat >= 29 && place.lat <= 34 && place.lng >= 34 && place.lng <= 36,
    );
  }
});

Deno.test("matchesBook checks each credit separately and tolerates absent credit fields", () => {
  const book = { title: "ספר לדוגמה", author: "נועה בדויה" };
  const credited = {
    pnx: {
      display: {
        title: ["ספר לדוגמה"],
        creator: ["אחרת, רינה : עורכת"],
        contributor: ["בדויה, נועה, translator"],
      },
    },
  };
  assert(matchesBook(credited, book));
  assert(
    matchesBook(
      { pnx: { display: { title: ["ספר לדוגמה"], creator: ["בדויה, נועה"] } } },
      book,
    ),
  );
  assertEquals(
    matchesBook({ pnx: { display: { title: ["ספר לדוגמה"] } } }, book),
    false,
  );
});

Deno.test("authorKey returns the normalized last word with two letters or more", () => {
  assertEquals(authorKey("נועה בְּדוּיָה."), "בדויה");
  assertEquals(authorKey("Nobody MADEUP"), "madeup");
  assertEquals(authorKey("נועה ב"), "");
  assertEquals(authorKey(""), "");
  assertEquals(authorKey(null), "");
});

Deno.test("authorSearchWord keeps an inner geresh and trims outer quotes", () => {
  assertEquals(authorSearchWord("נועה ג'דויה"), "ג'דויה");
  assertEquals(authorSearchWord("נועה צ׳דויה"), "צ׳דויה");
  assertEquals(authorSearchWord('נועה "בְּדוּיָה"'), "בדויה");
  assertEquals(authorSearchWord("נועה ׳בדויה׳"), "בדויה");
  assertEquals(authorSearchWord("Nobody 'MADEUP״ "), "madeup");
  assertEquals(authorSearchWord("נועה ב'"), "");
  assertEquals(authorSearchWord(""), "");
  assertEquals(authorSearchWord(null), "");
});
