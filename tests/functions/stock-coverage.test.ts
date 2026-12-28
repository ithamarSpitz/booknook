import { assertEquals } from "jsr:@std/assert";
import { TLV_LIBRARY_POINTS } from "../../public/js/stock-coverage.js";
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
