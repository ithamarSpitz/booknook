import { assertEquals, assertStrictEquals } from "jsr:@std/assert@1";
import { relinkWikidataBodyRetry } from "../../scripts/relink.ts";

const WIKIDATA = "https://www.wikidata.org/w/api.php?action=query";

function response(body: unknown, headers?: HeadersInit): Response {
  return new Response(JSON.stringify(body), { status: 200, headers });
}

function retryingFetch(
  replies: Response[],
  sleeps: number[],
  logs: string[] = [],
): typeof fetch {
  let call = 0;
  const base = (() => Promise.resolve(replies[call++])) as typeof fetch;
  return relinkWikidataBodyRetry(
    "dry",
    base,
    (milliseconds) => {
      sleeps.push(milliseconds);
      return Promise.resolve();
    },
    () => 0,
    (line) => logs.push(line),
  );
}

Deno.test("dry relink retries a maxlag body using Retry-After", async () => {
  const sleeps: number[] = [];
  const logs: string[] = [];
  const fetcher = retryingFetch(
    [
      response({ error: { code: "maxlag", lag: 2 } }, { "Retry-After": "5" }),
      response({ search: [] }),
    ],
    sleeps,
    logs,
  );

  const result = await fetcher(WIKIDATA);

  assertEquals(sleeps, [5_000]);
  assertEquals(await result.json(), { search: [] });
  assertEquals(logs, [JSON.stringify({
    host: "www.wikidata.org",
    code: "maxlag",
    seconds: 5,
  })]);
});

Deno.test("dry relink retries a ratelimited body with the default wait", async () => {
  const sleeps: number[] = [];
  const fetcher = retryingFetch([
    response({ error: { code: "ratelimited" } }),
    response({ search: [] }),
  ], sleeps);

  await fetcher(WIKIDATA);

  assertEquals(sleeps, [15_000]);
});

Deno.test("dry relink caps a body retry wait at ten minutes", async () => {
  const sleeps: number[] = [];
  const fetcher = retryingFetch([
    response({ error: { code: "maxlag" } }, { "Retry-After": "900" }),
    response({ search: [] }),
  ], sleeps);

  await fetcher(WIKIDATA);

  assertEquals(sleeps, [600_000]);
});

Deno.test("dry relink returns the sixth retryable error body", async () => {
  const sleeps: number[] = [];
  const fetcher = retryingFetch(
    Array.from(
      { length: 6 },
      () => response({ error: { code: "maxlag", lag: 1 } }),
    ),
    sleeps,
  );

  const result = await fetcher(WIKIDATA);

  assertEquals(sleeps, [1_000, 1_000, 1_000, 1_000, 1_000]);
  assertEquals(await result.json(), { error: { code: "maxlag", lag: 1 } });
});

Deno.test("body retry passes unrelated responses through without sleeping", async () => {
  const cases: Array<{ url: string; reply: Response }> = [
    { url: WIKIDATA, reply: response({ error: { code: "badvalue" } }) },
    { url: WIKIDATA, reply: new Response("not json", { status: 200 }) },
    { url: WIKIDATA, reply: new Response("unavailable", { status: 503 }) },
    {
      url: "https://query.wikidata.org/w/api.php?action=query",
      reply: response({ error: { code: "maxlag" } }),
    },
  ];

  for (const testCase of cases) {
    const sleeps: number[] = [];
    const fetcher = retryingFetch([testCase.reply], sleeps);
    const result = await fetcher(testCase.url);
    assertStrictEquals(result, testCase.reply);
    assertEquals(sleeps, []);
  }
});

Deno.test("live relink does not install the body retry wrapper", () => {
  const base = (() => Promise.resolve(new Response())) as typeof fetch;
  const wrapped = relinkWikidataBodyRetry(
    "live",
    base,
    () => Promise.resolve(),
  );

  assertStrictEquals(wrapped, base);
});
