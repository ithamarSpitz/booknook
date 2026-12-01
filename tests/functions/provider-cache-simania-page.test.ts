import { assertEquals } from "jsr:@std/assert@1";
import { cachedFetch, type CacheFs } from "../../scripts/lib/provider-cache.ts";

const BOOK_URL = "https://simania.co.il/book/4242";
const MCP_URL = "https://simania.co.il/api/mcp";

function cacheFor(response: Response) {
  const files = new Map<string, string>();
  const fs: CacheFs = {
    readTextFile: (path) =>
      files.has(path)
        ? Promise.resolve(files.get(path)!)
        : Promise.reject(new Error("missing")),
    writeTextFile: (path, text) => {
      files.set(path, text);
      return Promise.resolve();
    },
    mkdir: () => Promise.resolve(),
    rename: (from, to) => {
      files.set(to, files.get(from)!);
      files.delete(from);
      return Promise.resolve();
    },
  };
  let calls = 0;
  const fetchImpl = (() => {
    calls++;
    return Promise.resolve(response.clone());
  }) as typeof fetch;
  return {
    fetch: cachedFetch(fetchImpl, { dir: "/cache", fs }),
    calls: () => calls,
    files,
  };
}

async function requestTwice(
  url: string,
  response: Response,
  init?: RequestInit,
) {
  const cache = cacheFor(response);
  const first = await cache.fetch(url, init);
  const second = await cache.fetch(url, init);
  return { cache, first, second };
}

Deno.test("Simania book pages are stored when any title identifies Simania", async () => {
  const pages = [
    "<html><head><title>ספר מומצא | סימניה</title></head>" +
    "<body><svg><title>דירוג</title></svg></body></html>",
    "<html><body><svg><title>אייקון</title></svg>" +
    "<title>ספר מומצא | סימניה</title></body></html>",
  ];
  for (const page of pages) {
    const { cache } = await requestTwice(BOOK_URL, new Response(page));
    assertEquals(cache.calls(), 1);
    assertEquals(cache.files.size, 1);
  }
});

Deno.test("Simania challenge pages are rejected", async () => {
  const page =
    "<html><title>סימניה</title><svg><title>Just a moment…</title></svg></html>";
  const { cache } = await requestTwice(BOOK_URL, new Response(page));
  assertEquals(cache.calls(), 2);
  assertEquals(cache.files.size, 0);
});

Deno.test("Simania book page 403 responses are rejected", async () => {
  const { cache } = await requestTwice(
    BOOK_URL,
    new Response("blocked", { status: 403 }),
  );
  assertEquals(cache.calls(), 2);
  assertEquals(cache.files.size, 0);
});

Deno.test("Simania book page 404 responses are stored as empty", async () => {
  const { cache, second } = await requestTwice(
    BOOK_URL,
    new Response("missing", { status: 404 }),
  );
  assertEquals(cache.calls(), 1);
  assertEquals(second.status, 404);
  const [entry] = [...cache.files.values()].map((text) => JSON.parse(text));
  assertEquals(entry.empty, true);
});

Deno.test("passive challenge-platform markup does not reject a book page", async () => {
  const page = "<html><title>ספר מומצא | סימניה</title>" +
    '<script src="/cdn-cgi/challenge-platform/scripts/jsd/main.js"></script></html>';
  const { cache } = await requestTwice(BOOK_URL, new Response(page));
  assertEquals(cache.calls(), 1);
  assertEquals(cache.files.size, 1);
});

Deno.test("Simania MCP JSON body checks are unchanged", async () => {
  const valid = '{"jsonrpc":"2.0","result":{"content":[]}}';
  const stored = await requestTwice(
    MCP_URL,
    new Response(valid),
    { method: "POST", body: "{}" },
  );
  assertEquals(stored.cache.calls(), 1);

  const rejected = await requestTwice(
    MCP_URL,
    new Response("<html><title>סימניה</title></html>"),
    { method: "POST", body: "{}" },
  );
  assertEquals(rejected.cache.calls(), 2);
  assertEquals(rejected.cache.files.size, 0);
});
