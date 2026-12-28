import { assert, assertEquals } from "jsr:@std/assert@1";
import {
  lookupEvrit,
  STOCK_USER_AGENT,
} from "../../supabase/functions/_shared/evrit.ts";

const book = { title: "המצפן הסגול", author: "מיכל בדויה" };

function searchResponse(rows: unknown[]) {
  return Response.json({ results: { product: { r: rows } } });
}

Deno.test("evrit matches cleaned title and author instead of an earlier product", async () => {
  const result = await lookupEvrit(
    { title: "המצפן הסגול [מהדורה חגיגית]", author: "מיכל בדויה" },
    (async () =>
      searchResponse([
        {
          pd: {
            title: "המצפן הסגול",
            author: "אחר לגמרי",
            siteUrl: "https://www.e-vrit.co.il/product/7001/",
          },
        },
        {
          pd: {
            title: "המצפן הסגול",
            author: "בדויה, מיכל",
            siteUrl: "https://www.e-vrit.co.il/product/7002/",
          },
        },
      ])) as typeof fetch,
  );
  assertEquals(result, {
    status: "ok",
    url: "https://www.e-vrit.co.il/product/7002/",
  });
});

Deno.test("evrit author mismatch gives no match", async () => {
  const result = await lookupEvrit(
    book,
    (async () =>
      searchResponse([
        {
          pd: {
            title: book.title,
            author: "שלמה מומצא",
            siteUrl: "https://www.e-vrit.co.il/product/7003/",
          },
        },
      ])) as typeof fetch,
  );
  assertEquals(result, { status: "ok", url: null });
});

Deno.test("evrit rejects unsafe and non-product URLs", async () => {
  for (
    const siteUrl of [
      "https://www.e-vrit.co.il/search/7004",
      "https://example.test/product/7004/",
      "http://www.e-vrit.co.il/product/7004/",
    ]
  ) {
    const result = await lookupEvrit(
      book,
      (async () =>
        searchResponse([
          { pd: { title: book.title, author: book.author, siteUrl } },
        ])) as typeof fetch,
    );
    assertEquals(result, { status: "ok", url: null });
  }
});

Deno.test("evrit returns unknown for malformed JSON and non-2xx", async () => {
  for (
    const response of [
      new Response("not json"),
      new Response("failure", { status: 503 }),
    ]
  ) {
    assertEquals(
      await lookupEvrit(book, (async () => response) as typeof fetch),
      { status: "unknown", url: null },
    );
  }
});

Deno.test("evrit bounds a timeout", async () => {
  const fetcher =
    (async (_input: string | URL | Request, init?: RequestInit) =>
      await new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener(
          "abort",
          () => reject(new DOMException("Aborted", "AbortError")),
        );
      })) as typeof fetch;
  const started = performance.now();
  assertEquals(await lookupEvrit(book, fetcher, 30), {
    status: "unknown",
    url: null,
  });
  assert(performance.now() - started < 300);
});

Deno.test("evrit posts the cleaned title with the documented user agent", async () => {
  let call: { input: string; init?: RequestInit } | undefined;
  await lookupEvrit(
    { ...book, title: `${book.title} [כריכה אחרת]` },
    (async (input: string | URL | Request, init?: RequestInit) => {
      call = { input: String(input), init };
      return searchResponse([]);
    }) as typeof fetch,
  );
  assertEquals(call?.input, "https://www.e-vrit.co.il/api/search");
  assertEquals(call?.init?.method, "POST");
  assertEquals(
    new Headers(call?.init?.headers).get("User-Agent"),
    STOCK_USER_AGENT,
  );
  assertEquals(
    new Headers(call?.init?.headers).get("content-type"),
    "application/json",
  );
  assertEquals(call?.init?.body, JSON.stringify({ q: book.title }));
});
