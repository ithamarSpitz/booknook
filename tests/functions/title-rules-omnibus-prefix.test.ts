import { assertEquals, assertNotEquals } from "jsr:@std/assert@1";
import {
  titleBlock,
} from "../../supabase/functions/_shared/match/title-rules.ts";
import { titleMatches } from "../../supabase/functions/_shared/match/titles.ts";
import { MATCHER_VERSION } from "../../supabase/functions/_shared/match/version.ts";

Deno.test("shared-prefix slash omnibus does not match its first part", () => {
  const work = "Glass Harbor / Glass Harbor Returns";
  const candidate = "Glass Harbor";
  assertEquals(titleBlock(work, candidate), "omnibus");
  assertEquals(titleMatches(work, candidate), false);
});

Deno.test("shared-prefix slash omnibus does not block a candidate containing both parts", () => {
  assertNotEquals(
    titleBlock(
      "Glass Harbor / Glass Harbor Returns",
      "Glass Harbor and Glass Harbor Returns",
    ),
    "omnibus",
  );
});

Deno.test("shared-prefix slash omnibus keeps the existing second-part block", () => {
  assertEquals(
    titleBlock("Glass Harbor / Glass Harbor Returns", "Glass Harbor Returns"),
    "shared_prefix",
  );
});

Deno.test("shared-prefix ampersand omnibus follows the slash rule", () => {
  assertEquals(
    titleBlock("Glass Harbor & Glass Harbor Returns", "Glass Harbor"),
    "omnibus",
  );
});

Deno.test("weak and separator keeps its existing result", () => {
  assertEquals(
    titleBlock("Glass Harbor and Glass Harbor Returns", "Glass Harbor"),
    null,
  );
});

Deno.test("single-word first part is accepted for a strong separator", () => {
  assertEquals(
    titleBlock("Lantern / Lantern Returns", "Lantern"),
    "omnibus",
  );
});

Deno.test("single-word second part keeps its existing result", () => {
  assertEquals(titleBlock("Glass Harbor / Glass", "Glass Harbor"), null);
});

Deno.test("unrelated split parts keep the single-agreement omnibus path", () => {
  assertEquals(
    titleBlock("Glass Harbor / Ivory Beacon", "Glass Harbor"),
    "omnibus",
  );
});

Deno.test("matcher version reflects the omnibus rule change", () => {
  assertEquals(MATCHER_VERSION, 2);
});
