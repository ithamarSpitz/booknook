import { assertEquals, assertStringIncludes } from "jsr:@std/assert@1";
import { wikidataHebrewAuthors } from "../../supabase/functions/_shared/bridges.ts";

async function withFetch(
  fetcher: typeof fetch,
  run: () => Promise<void>,
): Promise<void> {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = fetcher;
  try {
    await run();
  } finally {
    globalThis.fetch = originalFetch;
  }
}

function sparql(bindings: unknown[]): Response {
  return new Response(JSON.stringify({ results: { bindings } }));
}

function queryOf(init?: RequestInit): string {
  return new URLSearchParams(String(init?.body)).get("query") ?? "";
}

Deno.test("wikidataHebrewAuthors drops writer=false and keeps writer=true for same invented name", async () => {
  await withFetch(
    () =>
      Promise.resolve(sparql([
        {
          name: { value: "Bram Alder" },
          he: { value: "ברם אלדר הצייר" },
          writer: { value: "false" },
        },
        {
          name: { value: "Bram Alder" },
          he: { value: "ברם אלדר המשורר" },
          writer: { value: "true" },
        },
      ])),
    async () => {
      const result = await wikidataHebrewAuthors(["Bram Alder"]);
      assertEquals(result, new Map([["Bram Alder", ["ברם אלדר המשורר"]]]));
    },
  );
});

Deno.test("wikidataHebrewAuthors keeps rows without a writer binding", async () => {
  await withFetch(
    () =>
      Promise.resolve(sparql([
        { name: { value: "Tamsin Finch" }, he: { value: "טמסין פינץ'" } },
      ])),
    async () => {
      const result = await wikidataHebrewAuthors(["Tamsin Finch"]);
      assertEquals(result, new Map([["Tamsin Finch", ["טמסין פינץ'"]]]));
    },
  );
});

Deno.test("wikidataHebrewAuthors keeps person with no occupation and builds has-occupation + writer clauses", async () => {
  const queries: string[] = [];
  await withFetch(
    (_input, init) => {
      queries.push(queryOf(init));
      return Promise.resolve(sparql([
        {
          name: { value: "Orin Vance" },
          he: { value: "אורין ואנס" },
          writer: { value: "true" },
        },
      ]));
    },
    async () => {
      const result = await wikidataHebrewAuthors(["Orin Vance"]);
      assertEquals(result, new Map([["Orin Vance", ["אורין ואנס"]]]));
    },
  );
  assertEquals(queries.length, 1);
  const query = queries[0];
  assertStringIncludes(query, "wdt:P106 ?anyOcc");
  assertStringIncludes(query, "! ?hasOcc".replace(" ", ""));
  assertStringIncludes(query, "wdt:P106/wdt:P279* wd:Q36180");
  assertStringIncludes(query, "wd:Q482980");
  assertStringIncludes(query, "wd:Q214917");
  assertStringIncludes(query, "wdt:P800");
  for (const workType of ["Q571", "Q8261", "Q7725634", "Q47461344", "Q49084", "Q25379"]) {
    assertStringIncludes(query, `wd:${workType}`);
  }
});
