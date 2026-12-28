import { assertEquals } from "jsr:@std/assert";
import {
  GOLDMUND_POINTS,
  TLV_LIBRARY_POINTS,
} from "../../public/js/stock-coverage.js";
import { GOLDMUND_PLACE } from "../../supabase/functions/_shared/goldmund.ts";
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

Deno.test("browser Goldmund point matches the server store", () => {
  assertEquals(GOLDMUND_POINTS.map((point) => [...point]), [[
    Math.round(GOLDMUND_PLACE.lat * 1e4),
    Math.round(GOLDMUND_PLACE.lng * 1e4),
  ]]);
});
