import { assertEquals } from "jsr:@std/assert";
import {
  BOOKSEFER_POINTS,
  GOLDMUND_POINTS,
  HAIFA_LIBRARY_POINTS,
  SIMANIA_STORE_POINTS,
  TIRAT_LIBRARY_POINTS,
  TLV_LIBRARY_POINTS,
} from "../../public/js/stock-coverage.js";
import { BOOKSEFER_PLACE } from "../../supabase/functions/_shared/booksefer.ts";
import { GOLDMUND_PLACE } from "../../supabase/functions/_shared/goldmund.ts";
import { BRANCHES } from "../../supabase/functions/_shared/haifa-catalog.ts";
import { SIMANIA_STORES } from "../../supabase/functions/_shared/simania-stores.ts";
import { TLV_LIBRARIES } from "../../supabase/functions/_shared/tlv-libraries.ts";

Deno.test("browser coverage points match the server library list", () => {
  assertEquals(TLV_LIBRARY_POINTS.length, TLV_LIBRARIES.length);
  TLV_LIBRARIES.forEach((library, index) => {
    assertEquals(
      [...TLV_LIBRARY_POINTS[index]],
      [Math.round(library.lat * 1e4), Math.round(library.lng * 1e4)],
    );
  });
});

for (const [source, points] of [
  ["haifa-libraries", HAIFA_LIBRARY_POINTS],
  ["tirat-library", TIRAT_LIBRARY_POINTS],
] as const) {
  Deno.test(`browser coverage points match the server ${source} branch list`, () => {
    assertEquals(points.length, BRANCHES[source].length);
    BRANCHES[source].forEach((branch, index) => {
      assertEquals(
        [...points[index]],
        [Math.round(branch.lat * 1e4), Math.round(branch.lng * 1e4)],
      );
    });
  });
}

Deno.test("browser Goldmund point matches the server store", () => {
  assertEquals(GOLDMUND_POINTS.map((point) => [...point]), [[
    Math.round(GOLDMUND_PLACE.lat * 1e4),
    Math.round(GOLDMUND_PLACE.lng * 1e4),
  ]]);
});

Deno.test("browser Simania store points match the server store list", () => {
  assertEquals(SIMANIA_STORE_POINTS.length, SIMANIA_STORES.length);
  SIMANIA_STORES.forEach(({ place }, index) => {
    assertEquals(
      [...SIMANIA_STORE_POINTS[index]],
      [Math.round(place.lat * 1e4), Math.round(place.lng * 1e4)],
    );
  });
});

Deno.test("browser Booksefer point matches the server store", () => {
  assertEquals(BOOKSEFER_POINTS.map((point) => [...point]), [[
    Math.round(BOOKSEFER_PLACE.lat * 1e4),
    Math.round(BOOKSEFER_PLACE.lng * 1e4),
  ]]);
});
