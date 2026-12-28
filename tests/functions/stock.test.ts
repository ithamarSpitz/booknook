import { assert, assertEquals } from "jsr:@std/assert@1";
import {
  authorKey,
  authorSearchWord,
  bookTitleForSearch,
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

Deno.test("bookTitleForSearch removes edition tags but preserves volume markers", () => {
  assertEquals(
    bookTitleForSearch("כותרת בדויה [מהדורת 1999]"),
    "כותרת בדויה",
  );
  assertEquals(bookTitleForSearch("כותרת בדויה"), "כותרת בדויה");
  assertEquals(
    bookTitleForSearch("כותרת בדויה (כרך ב)"),
    "כותרת בדויה (כרך ב)",
  );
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

Deno.test("matchesBook ignores book metadata tags but distinguishes volumes", () => {
  assert(
    matchesBook(doc("כותרת בדויה / נועה בדויה", "בדויה, נועה"), {
      title: "כותרת בדויה [מהדורת 1999]",
      author: "נועה בדויה (בדוייה)",
    }),
  );
  assertEquals(
    matchesBook(doc("כותרת בדויה (כרך ב)", "בדויה, נועה"), {
      title: "כותרת בדויה (כרך א)",
      author: "נועה בדויה",
    }),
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

Deno.test("the central library pin is within 100 metres of its verified location", () => {
  const branch = TLV_LIBRARIES.find((place) => place.code === "SZ");
  assert(branch);
  const expected = { lat: 32.0765605, lng: 34.7864209 };
  const radians = (degrees: number) => degrees * Math.PI / 180;
  const dLat = radians(branch.lat - expected.lat);
  const dLng = radians(branch.lng - expected.lng);
  const a = Math.sin(dLat / 2) ** 2
    + Math.cos(radians(expected.lat)) * Math.cos(radians(branch.lat))
      * Math.sin(dLng / 2) ** 2;
  const metres = 6371000 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  assert(metres < 100);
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
  assertEquals(authorKey("נועה בדויה (בדוייה)"), "בדויה");
  assertEquals(authorKey("נועה בְּדוּיָה."), "בדויה");
  assertEquals(authorKey("Nobody MADEUP"), "madeup");
  assertEquals(authorKey("נועה ב"), "");
  assertEquals(authorKey(""), "");
  assertEquals(authorKey(null), "");
});

Deno.test("authorSearchWord keeps an inner geresh and trims outer quotes", () => {
  assertEquals(authorSearchWord("נועה בדויה (בדוייה)"), "בדויה");
  assertEquals(authorSearchWord("נועה ג'דויה"), "ג'דויה");
  assertEquals(authorSearchWord("נועה צ׳דויה"), "צ׳דויה");
  assertEquals(authorSearchWord('נועה "בְּדוּיָה"'), "בדויה");
  assertEquals(authorSearchWord("נועה ׳בדויה׳"), "בדויה");
  assertEquals(authorSearchWord("Nobody 'MADEUP״ "), "madeup");
  assertEquals(authorSearchWord("נועה ב'"), "");
  assertEquals(authorSearchWord(""), "");
  assertEquals(authorSearchWord(null), "");
});
