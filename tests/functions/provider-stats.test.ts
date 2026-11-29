import { assertEquals } from "jsr:@std/assert@1";
import {
  classifyUrl,
  newProviderStats,
  statsFetch,
  statsSession,
} from "../../scripts/lib/provider-stats.ts";

Deno.test("statsFetch counts by group and status with an injected clock", async () => {
  const statuses: Record<string, number> = {
    "https://api.hardcover.app/v1/graphql": 200,
    "https://www.wikidata.org/w/api.php": 429,
    "https://simania.co.il/api/mcp": 404,
    "https://nli.alma.exlibrisgroup.com/sru": 503,
    "https://example.com/x": 200,
  };
  const stub = ((input: RequestInfo | URL) =>
    Promise.resolve(
      new Response("{}", { status: statuses[String(input)] }),
    )) as typeof fetch;
  let t = 0;
  const stats = newProviderStats();
  const f = statsFetch(stub, stats, () => (t += 10));
  for (const url of Object.keys(statuses)) await f(url);
  assertEquals(stats.hardcover.ok, 1);
  assertEquals(stats.hardcover.ms, 10);
  assertEquals(stats.wikimedia.s429, 1);
  assertEquals(stats.wikimedia.s4xx, 1);
  assertEquals(stats.simania.s4xx, 1);
  assertEquals(stats.simania.s429, 0);
  assertEquals(stats.nli.s5xx, 1);
  assertEquals(stats.other.requests, 1);
  assertEquals(classifyUrl("https://en.wiktionary.org/x"), "wikimedia");
});

Deno.test("a thrown fetch counts as errors", async () => {
  const stats = newProviderStats();
  const f = statsFetch(
    (() => Promise.reject(new Error("boom"))) as typeof fetch,
    stats,
    () => 0,
  );
  let thrown = false;
  try {
    await f("https://simania.co.il/api/mcp");
  } catch {
    thrown = true;
  }
  assertEquals(thrown, true);
  assertEquals(stats.simania.requests, 1);
  assertEquals(stats.simania.errors, 1);
  assertEquals(stats.simania.ok, 0);
});

Deno.test("cache hits are calls that never reached the network", async () => {
  const session = statsSession();
  const seen = new Set<string>();
  const base = (() => Promise.resolve(new Response("{}"))) as typeof fetch;
  const f = session.wrap(base, (inner) =>
    ((input: RequestInfo | URL) => {
      const url = String(input);
      if (seen.has(url)) return Promise.resolve(new Response("{}"));
      seen.add(url);
      return inner(input);
    }) as typeof fetch);
  await f("https://www.wikidata.org/a");
  await f("https://www.wikidata.org/a");
  const line = JSON.parse(session.line());
  assertEquals(line.providers.wikimedia.requests, 1);
  assertEquals(line.providers.wikimedia.cache_hits, 1);
});
