import { assertEquals, assertStringIncludes } from "jsr:@std/assert@1";
import { wikidataHebrewAuthors } from "../../supabase/functions/_shared/bridges.ts";

function sparql(bindings: unknown[]): Response {
  return new Response(JSON.stringify({ results: { bindings } }));
}

function queryOf(init?: RequestInit): string {
  return new URLSearchParams(String(init?.body)).get("query") ?? "";
}

Deno.test("wikidataHebrewAuthors keeps an invented person whose only writer evidence is an authored work", async () => {
  const originalFetch = globalThis.fetch;
  let query = "";
  globalThis.fetch = (_input, init) => {
    query = queryOf(init);
    return Promise.resolve(sparql([{
      name: { value: "Elian Marrow" },
      he: { value: "אליאן מארו" },
      writer: { value: "true" },
    }]));
  };

  try {
    const result = await wikidataHebrewAuthors(["Elian Marrow"]);
    assertEquals(result, new Map([["Elian Marrow", ["אליאן מארו"]]]));
  } finally {
    globalThis.fetch = originalFetch;
  }

  const authoredStart = query.indexOf("?b wdt:P50 ?item");
  const authoredEnd = query.indexOf("AS ?authored", authoredStart);
  assertEquals(authoredStart >= 0, true);
  assertEquals(authoredEnd > authoredStart, true);
  const authoredArm = query.slice(authoredStart, authoredEnd);
  assertStringIncludes(authoredArm, "?b wdt:P31 ?t");
  assertEquals(authoredArm.includes("P279*"), false);
  for (const workType of ["Q571", "Q8261", "Q7725634", "Q47461344", "Q49084", "Q25379"]) {
    assertStringIncludes(authoredArm, `wd:${workType}`);
  }
  assertStringIncludes(query, "?writtenWork || ?authored AS ?writer");
});
