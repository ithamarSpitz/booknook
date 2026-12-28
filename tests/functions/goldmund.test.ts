import { assertEquals } from "jsr:@std/assert@1";
import {
  GOLDMUND_PLACE,
  goldmundPlaces,
  parseGoldmundCatalog,
} from "../../supabase/functions/_shared/goldmund.ts";

Deno.test("goldmund rejects non-arrays and undersized catalogs", () => {
  assertEquals(parseGoldmundCatalog({}), null);
  assertEquals(
    parseGoldmundCatalog(Array.from({ length: 999 }, (_, index) => ({
      title: `כותרת מומצאת ${index}`,
      author: "מחברת בדויה",
      price: 10,
      condition: "טוב",
    }))),
    null,
  );
});

Deno.test("goldmund keeps valid items and normalizes missing authors", () => {
  const input: unknown[] = Array.from({ length: 999 }, (_, index) => ({
    title: `ספר מומצא ${index}`,
    author: "סופר בדוי",
  }));
  input.push({ title: "  " }, { title: "הפריט האחרון", author: 42 });
  const parsed = parseGoldmundCatalog(input);
  assertEquals(parsed?.length, 1000);
  assertEquals(parsed?.at(-1), ["הפריט האחרון", ""]);
});

Deno.test("goldmund ignores an edition tag on the catalog side", () => {
  assertEquals(
    goldmundPlaces(
      [["המגדל הירוק [מהדורת כיס]", "בדויה, רות"]],
      { title: "המגדל הירוק", author: "רות בדויה" },
    ),
    [GOLDMUND_PLACE],
  );
});

Deno.test("goldmund rejects an author mismatch", () => {
  assertEquals(
    goldmundPlaces(
      [["המגדל הירוק", "יוצר אחר"]],
      { title: "המגדל הירוק", author: "רות בדויה" },
    ),
    [],
  );
});
