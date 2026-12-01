import { FakeTime } from "jsr:@std/testing@1/time";
import { assertEquals } from "jsr:@std/assert@1";
import {
  cachedFetch,
  type CacheFs,
  type CacheStats,
} from "../../scripts/lib/provider-cache.ts";
import { main, type RunDeps } from "../../scripts/rematch-cached.ts";
import { memoryAuthorStore } from "../../scripts/lib/link-proposal.ts";

const WD = "https://www.wikidata.org/w/api.php?x=1";

function memoryFs() {
  const files = new Map<string, string>();
  const fs: CacheFs = {
    readTextFile: (p) =>
      files.has(p)
        ? Promise.resolve(files.get(p)!)
        : Promise.reject(new Error("ENOENT")),
    writeTextFile: (p, t) => {
      files.set(p, t);
      return Promise.resolve();
    },
    mkdir: () => Promise.resolve(),
    rename: (a, b) => {
      files.set(b, files.get(a)!);
      files.delete(a);
      return Promise.resolve();
    },
  };
  return { files, fs };
}

// Default answers have each provider's valid shape (S54 allowlist checks).
const VALID_SIMANIA =
  '{"jsonrpc":"2.0","result":{"content":[{"type":"text","text":"שלום"}]}}';
const VALID_WIKIDATA = '{"search":[{"id":"Q1","label":"שלום"}]}';

async function setup(
  respond: (url: string) => Response = (url) =>
    new Response(url.includes("simania") ? VALID_SIMANIA : VALID_WIKIDATA, {
      status: 200,
      headers: { "content-type": "text/plain; charset=utf-8" },
    }),
) {
  const dir = "/cache";
  const mem = memoryFs();
  const clock = { t: 1000 };
  const stats: CacheStats = { hits: 0, misses: 0, stored: 0, rejected: 0 };
  let calls = 0;
  const base = ((i: unknown, _n?: unknown) => {
    calls++;
    const r = respond(i instanceof Request ? i.url : String(i));
    if (r.status === 0) return Promise.reject(new Error("boom"));
    return Promise.resolve(r);
  }) as unknown as typeof fetch;
  const f = cachedFetch(base, {
    dir,
    fs: mem.fs,
    ttlMs: 100,
    now: () => clock.t,
    stats,
  });
  return { dir, mem, clock, stats, f, calls: () => calls };
}

Deno.test("second identical GET is served from disk; response rebuilt", async () => {
  const s = await setup();
  const a = await s.f(WD);
  const b = await s.f(WD);
  assertEquals(s.calls(), 1);
  assertEquals(b.status, a.status);
  assertEquals(b.headers.get("content-type"), "text/plain; charset=utf-8");
  assertEquals(await b.text(), await a.text());
  assertEquals(s.stats, { hits: 1, misses: 1, stored: 1, rejected: 0 });
});

Deno.test("JSON-RPC id does not affect the key", async () => {
  const s = await setup();
  const body = (id: number, name: string) =>
    JSON.stringify({
      jsonrpc: "2.0",
      id,
      method: "tools/call",
      params: { name },
    });
  const url = "https://simania.co.il/mcp";
  await s.f(url, { method: "POST", body: body(1, "books_search") });
  await s.f(url, { method: "POST", body: body(7, "books_search") });
  assertEquals(s.calls(), 1);
  await s.f(url, { method: "POST", body: body(8, "book_details") });
  assertEquals(s.calls(), 2);
});

Deno.test("different bodies are different keys", async () => {
  const s = await setup();
  await s.f(WD, { method: "POST", body: "a" });
  await s.f(WD, { method: "POST", body: "b" });
  await s.f(WD, { method: "POST", body: "a" });
  assertEquals(s.calls(), 2);
});

Deno.test("expired entry refetches", async () => {
  const s = await setup();
  await s.f(WD);
  s.clock.t += 101;
  await s.f(WD);
  assertEquals(s.calls(), 2);
});

Deno.test("500 and thrown fetch are not stored", async () => {
  const s = await setup(() => new Response("x", { status: 500 }));
  await s.f(WD);
  await s.f(WD);
  assertEquals(s.calls(), 2);
  assertEquals(s.stats.stored, 0);
  const t = await setup(() => ({ status: 0 }) as Response);
  let threw = 0;
  for (let i = 0; i < 2; i++) {
    try {
      await t.f(WD);
    } catch {
      threw++;
    }
  }
  assertEquals(threw, 2);
  assertEquals(t.stats.stored, 0);
});

Deno.test("wiktionary 404 is stored, wikidata 404 is not", async () => {
  const s = await setup(() => new Response("nope", { status: 404 }));
  const w = "https://en.wiktionary.org/w/api.php?q=1";
  await s.f(w);
  const hit = await s.f(w);
  assertEquals(s.calls(), 1);
  assertEquals(hit.status, 404);
  await s.f(WD);
  await s.f(WD);
  assertEquals(s.calls(), 3);
});

const HC = "https://api.hardcover.app/v1/graphql";
const post = (body: string, headers: Record<string, string> = {}) => ({
  method: "POST",
  body,
  headers,
});

Deno.test("error bodies are not stored and count as rejected", async () => {
  const cases: [string, string, string][] = [
    [
      "https://www.simania.co.il/rpc",
      '{"jsonrpc":"2.0","error":{"code":1}}',
      "a",
    ],
    [
      "https://www.simania.co.il/rpc",
      '{"result":{"isError":true,"content":[1]}}',
      "b",
    ],
    ["https://nli.alma.exlibrisgroup.com/x", '{"diagnostics":[{"m":1}]}', "c"],
    [HC, '{"errors":[{"message":"x"}]}', "d"],
    [
      "https://www.simania.co.il/rpc",
      'event: message\ndata: {"jsonrpc":"2.0","error":{"code":1}}\n\n',
      "e",
    ],
    [
      "https://www.simania.co.il/rpc",
      'event: message\ndata: {"result":{"isError":true,"content":[]}}\n\n',
      "f",
    ],
    [
      "https://www.simania.co.il/rpc",
      'event: message\ndata: {"result":{"content":[{"type":"text","text":"{\\"error\\":\\"boom\\"}"}]}}\n\n',
      "g",
    ],
    [
      "https://nli.alma.exlibrisgroup.com/x",
      "<zs:searchRetrieveResponse><zs:diagnostics><d/></zs:diagnostics></zs:searchRetrieveResponse>",
      "h",
    ],
    // malformed 200 answers (gateway / captcha pages, wrong shapes)
    [WD, "<html>captcha</html>", "i"],
    ["https://query.wikidata.org/sparql", "<html>busy</html>", "j"],
    [HC, "<html>bad gateway</html>", "k"],
    [HC, '{"error":"invalid token"}', "l"],
    [HC, '{"foo":1}', "m"],
    ["https://www.simania.co.il/rpc", '{"foo":1}', "n"],
    ["https://www.simania.co.il/rpc", "<html>oops</html>", "o"],
    ["https://nli.alma.exlibrisgroup.com/x", "<html>oops</html>", "p"],
    ["https://en.wiktionary.org/w/api.php?q=1", "<html>x</html>", "q"],
  ];
  for (const [url, text, q] of cases) {
    const s = await setup(() => new Response(text, { status: 200 }));
    await s.f(url, post(q));
    assertEquals(s.stats.rejected, 1);
    assertEquals(s.stats.stored, 0);
    assertEquals(s.mem.files.size, 0);
  }
});

Deno.test("valid provider bodies are stored", async () => {
  const cases: [string, string][] = [
    [WD, '{"entities":{}}'],
    ["https://query.wikidata.org/sparql", '{"results":{"bindings":[]}}'],
    ["https://www.simania.co.il/rpc", '{"jsonrpc":"2.0","result":{"content":[]}}'],
    [
      "https://www.simania.co.il/rpc",
      'event: message\ndata: {"jsonrpc":"2.0","result":{"content":[]}}\n\n',
    ],
    [
      "https://nli.alma.exlibrisgroup.com/x",
      "<zs:searchRetrieveResponse><zs:records/></zs:searchRetrieveResponse>",
    ],
    ["https://en.wiktionary.org/w/api.php?q=1", '{"he":[{"definitions":[]}]}'],
    [HC, '{"data":{"books":[]}}'],
  ];
  for (const [url, text] of cases) {
    const s = await setup(() => new Response(text, { status: 200 }));
    await s.f(url, post("q"));
    assertEquals(s.stats.stored, 1, url);
    assertEquals(s.stats.rejected, 0, url);
  }
});

Deno.test("valid hardcover body is stored without request headers", async () => {
  const s = await setup(() => new Response('{"data":{"books":[{"id":1}]}}'));
  const req = post('{"query":"{ books { id } }"}', {
    authorization: "Bearer SECRET",
  });
  await s.f(HC, req);
  const hit = await s.f(HC, req);
  assertEquals(s.calls(), 1);
  assertEquals(await hit.text(), '{"data":{"books":[{"id":1}]}}');
  for (const text of s.mem.files.values()) {
    assertEquals(text.includes("SECRET"), false);
    assertEquals(text.includes("authorization"), false);
  }
});

const DAY = 24 * 60 * 60 * 1000;

/** Fetches the same request twice, `ms` apart; returns the network calls. */
async function probe(url: string, body: string, ms: number) {
  const mem = memoryFs();
  const clock = { t: 0 };
  let calls = 0;
  const f = cachedFetch(
    (() => {
      calls++;
      return Promise.resolve(new Response(body));
    }) as unknown as typeof fetch,
    { dir: "/c", fs: mem.fs, now: () => clock.t },
  );
  const req = post('{"query":"q"}');
  await f(url, req);
  clock.t += ms;
  await f(url, req);
  return calls;
}

Deno.test("empty answers expire after 7 days, non-empty after 30", async () => {
  const SIM = "https://www.simania.co.il/rpc";
  const NLI = "https://nli.alma.exlibrisgroup.com/x";
  const SPARQL = "https://query.wikidata.org/sparql";
  const sse = (payload: string) =>
    `event: message\ndata: ${
      JSON.stringify({
        jsonrpc: "2.0",
        result: { content: [{ type: "text", text: payload }] },
      })
    }\n\n`;
  const sru = (records: number, rows: string) =>
    `<zs:searchRetrieveResponse><zs:numberOfRecords>${records}` +
    `</zs:numberOfRecords>${rows}</zs:searchRetrieveResponse>`;
  const cases: [string, string, boolean][] = [
    // url, body, empty
    [SIM, sse("[]"), true],
    [SIM, sse("null"), true],
    [SIM, sse('{"books":[]}'), true],
    [SIM, sse('[{"bookId":7,"title":"x"}]'), false],
    [NLI, sru(0, ""), true],
    [NLI, sru(3, "<zs:records><zs:record/></zs:records>"), false],
    [HC, '{"data":{"books":[]}}', true],
    [HC, '{"data":{"book":null}}', true],
    [HC, '{"data":{"books":[{"id":1}]}}', false],
    [WD, '{"search":[]}', true],
    [WD, '{"search":[{"id":"Q1"}]}', false],
    [WD, '{"entities":{"Q1":{"missing":""}}}', true],
    [WD, '{"entities":{"Q1":{"id":"Q1"}}}', false],
    [SPARQL, '{"results":{"bindings":[]}}', true],
    [SPARQL, '{"results":{"bindings":[{"x":1}]}}', false],
  ];
  for (const [url, body, empty] of cases) {
    const label = `${url} ${body}`;
    assertEquals(await probe(url, body, 6 * DAY), 1, label);
    assertEquals(await probe(url, body, 8 * DAY), empty ? 2 : 1, label);
    assertEquals(await probe(url, body, 29 * DAY), empty ? 2 : 1, label);
    assertEquals(await probe(url, body, 31 * DAY), 2, label);
  }
});

Deno.test("TTL boundaries are inclusive", async () => {
  const empty = '{"data":{"books":[]}}';
  assertEquals(await probe(HC, empty, 7 * DAY), 1);
  assertEquals(await probe(HC, empty, 7 * DAY + 1), 2);
  const full = '{"data":{"books":[{"id":1}]}}';
  assertEquals(await probe(HC, full, 30 * DAY), 1);
  assertEquals(await probe(HC, full, 30 * DAY + 1), 2);
});

Deno.test("a v:1 entry is a miss", async () => {
  const s = await setup();
  await s.f(WD);
  for (const [k, t] of s.mem.files) {
    s.mem.files.set(k, t.replace('"v":2', '"v":1'));
  }
  await s.f(WD);
  assertEquals(s.calls(), 2);
});

Deno.test("hardcover budget query is never cached", async () => {
  // A storable Hardcover answer: only the query decides that it is skipped.
  const body = '{"data":{"me":[{"id":1}]}}';
  const s = await setup(() => new Response(body));
  for (let i = 0; i < 2; i++) await s.f(HC, post('{"query":"{ me { id } }"}'));
  assertEquals(s.calls(), 2);
  assertEquals(s.mem.files.size, 0);
  assertEquals(s.stats, { hits: 0, misses: 0, stored: 0, rejected: 0 });
  // Control: the same answer under another query is cached.
  const c = await setup(() => new Response(body));
  for (let i = 0; i < 2; i++) {
    await c.f(HC, post('{"query":"{ books { id } }"}'));
  }
  assertEquals(c.calls(), 1);
  assertEquals(c.stats, { hits: 1, misses: 1, stored: 1, rejected: 0 });
});

Deno.test("rematch-cached output is the same with and without --cache-dir", async () => {
  const run = async (extra: string[]) => {
    const lines: string[] = [];
    const deps: Partial<RunDeps> = {
      loadOperatorEnv: (() => ({})) as unknown as RunDeps["loadOperatorEnv"],
      openProdDb: (() =>
        Promise.resolve({
          end: () => Promise.resolve(),
        })) as unknown as RunDeps[
          "openProdDb"
        ],
      checkHardcoverBudget: () => Promise.resolve(true),
      hardcoverDailyRemaining: () => Promise.resolve(5000),
      loadWorks: () => Promise.resolve([]),
      authorStore: () => memoryAuthorStore(),
      loadLinkedSimaniaIds: () => Promise.resolve(new Set<number>()),
      wikidataHebrewAuthors: () => Promise.resolve(new Map()),
      sleep: () => Promise.resolve(),
      now: () => new Date(0),
      log: (m) => lines.push(m),
      error: () => {},
    };
    const code = await main(extra, deps);
    return { code, lines };
  };
  const plain = await run([]);
  const cached = await run(["--cache-dir", "/tmp/unused-cache"]);
  assertEquals(cached, plain);
});

// S54-T4 hand-fix: positive shapes only; one malformed and one valid case per change.
Deno.test("allowlist: malformed 200 bodies are rejected per provider", async () => {
  const SIM = "https://www.simania.co.il/rpc";
  const ok = '{"jsonrpc":"2.0","result":{"content":[]}}';
  const cases: [string, string][] = [
    // 1. Wikidata: no results.bindings array, entities object or search array.
    [WD, "{}"],
    [WD, '{"foo":1}'],
    [WD, '{"search":"x"}'],
    [WD, '{"entities":[]}'],
    // 2. Simania: every frame must be JSON-RPC with an object result holding content.
    [SIM, `data: ${ok}\ndata: <html>oops</html>\n`],
    [SIM, `data: ${ok}\ndata: {"foo":1}\n`],
    [SIM, `data: ${ok}\ndata: {"jsonrpc":"2.0","error":{"code":1}}\n`],
    [SIM, '{"jsonrpc":"2.0","result":null}'],
    [SIM, '{"jsonrpc":"2.0","result":"x"}'],
    [SIM, '{"jsonrpc":"2.0","result":{"text":"no content"}}'],
    // 3. Hardcover: data must be a non-null object.
    [HC, '{"data":null}'],
    [HC, '{"data":[]}'],
    [HC, '{"data":"x"}'],
    // 5. Wiktionary: the client reads the `he` array; API errors are rejected.
    ["https://en.wiktionary.org/w/api.php?q=1", '{"error":{"code":"x"}}'],
    ["https://en.wiktionary.org/w/api.php?q=1", "[]"],
  ];
  for (const [url, text] of cases) {
    const s = await setup(() => new Response(text, { status: 200 }));
    await s.f(url, post("q"));
    assertEquals(s.stats.stored, 0, `${url} ${text}`);
    assertEquals(s.stats.rejected, 1, `${url} ${text}`);
    assertEquals(s.mem.files.size, 0, `${url} ${text}`);
  }
});

Deno.test("allowlist: valid shapes for the hand-fixed checks are stored", async () => {
  const SIM = "https://www.simania.co.il/rpc";
  const frame = '{"jsonrpc":"2.0","result":{"content":[{"type":"text","text":"[]"}]}}';
  const cases: [string, string][] = [
    [WD, '{"search":[]}'],
    [WD, '{"entities":{"Q1":{"id":"Q1"}}}'],
    ["https://query.wikidata.org/sparql", '{"results":{"bindings":[{}]}}'],
    [SIM, `event: message\ndata: ${frame}\n\ndata: ${frame}\n`],
    [HC, '{"data":{"book":null}}'],
    ["https://en.wiktionary.org/w/api.php?q=1", '{"he":[{"definitions":[{"definition":"eye"}]}]}'],
  ];
  for (const [url, text] of cases) {
    const s = await setup(() => new Response(text, { status: 200 }));
    await s.f(url, post("q"));
    assertEquals(s.stats.stored, 1, `${url} ${text}`);
    assertEquals(s.stats.rejected, 0, `${url} ${text}`);
  }
});

Deno.test("simania empty detection counts only known result lists", async () => {
  const SIM = "https://www.simania.co.il/rpc";
  const wrap = (payload: unknown) =>
    JSON.stringify({
      jsonrpc: "2.0",
      result: { content: [{ type: "text", text: JSON.stringify(payload) }] },
    });
  const entry = async (payload: unknown) => {
    const s = await setup(() => new Response(wrap(payload), { status: 200 }));
    await s.f(SIM, post("q"));
    const [text] = [...s.mem.files.values()];
    return JSON.parse(text).empty as boolean;
  };
  // 4. Empty: null, [], {}, or only empty known lists.
  assertEquals(await entry(null), true);
  assertEquals(await entry([]), true);
  assertEquals(await entry({ books: [] }), true);
  assertEquals(await entry({ results: [], items: [] }), true);
  // An object with any other field is an answer (30-day TTL).
  assertEquals(await entry({ title: "x", tags: [] }), false);
  assertEquals(await entry({ books: [], total: 0 }), false);
  assertEquals(await entry({ books: [{ id: 1 }] }), false);
});

Deno.test("a failed second rename removes the temp file", async () => {
  const removed: string[] = [];
  const mem = memoryFs();
  const fs: CacheFs = {
    ...mem.fs,
    rename: () => Promise.reject(new Error("EBUSY")),
    remove: (p) => {
      removed.push(p);
      mem.files.delete(p);
      return Promise.resolve();
    },
  };
  const stats: CacheStats = { hits: 0, misses: 0, stored: 0, rejected: 0 };
  const base = (() =>
    Promise.resolve(
      new Response(VALID_WIKIDATA, { status: 200 }),
    )) as unknown as typeof fetch;
  const f = cachedFetch(base, { dir: "/cache", fs, stats });
  const response = await f(WD);
  assertEquals(response.status, 200); // the run is not broken
  assertEquals(stats.stored, 0);
  assertEquals([...mem.files.keys()].filter((k) => k.endsWith(".tmp")), []);
  assertEquals(removed.some((p) => p.endsWith(".tmp")), true);
});

Deno.test("a stray .tmp file is never read as an entry", async () => {
  const s = await setup();
  s.mem.files.set(
    "/cache/stray.json.0000.tmp",
    JSON.stringify({ v: 2, status: 200, body: "{}", savedAt: s.clock.t }),
  );
  await s.f(WD);
  assertEquals(s.calls(), 1);
  assertEquals(s.stats.hits, 0);
});

Deno.test("wiktionary 200 without a Hebrew section is stored as empty", async () => {
  const WK = "https://en.wiktionary.org/w/api.php?q=1";
  const entry = async (text: string) => {
    const s = await setup(() => new Response(text, { status: 200 }));
    await s.f(WK, post("q"));
    assertEquals(s.stats.stored, 1, text);
    return JSON.parse([...s.mem.files.values()][0]).empty as boolean;
  };
  assertEquals(await entry('{"en":[{"definitions":[]}]}'), true);
  assertEquals(await entry('{"he":[]}'), true);
  assertEquals(await entry('{"he":[{"definitions":[{"definition":"eye"}]}]}'), false);
});


// === Concurrent identical requests: no sharing, nobody left pending ===

Deno.test("two concurrent identical requests produce two fetches", async () => {
  const mem = memoryFs();
  let calls = 0;
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  // Each fetch waits on the gate, so both requests miss the cache before
  // either response is stored.
  const base = (async () => {
    calls++;
    await gate;
    return new Response(VALID_WIKIDATA, { status: 200 });
  }) as unknown as typeof fetch;
  const f = cachedFetch(base, {
    dir: "/cache",
    fs: mem.fs,
    ttlMs: 100,
    now: () => 1000,
    stats: { hits: 0, misses: 0, stored: 0, rejected: 0 },
  });
  const both = Promise.all([f(WD), f(WD)]);
  while (calls < 2) await new Promise((r) => setTimeout(r, 0));
  release();
  const [a, b] = await both;
  assertEquals(calls, 2);
  assertEquals(await a.text(), VALID_WIKIDATA);
  assertEquals(await b.text(), VALID_WIKIDATA);
});

Deno.test("failed and non-storable first responses leave no caller pending", async () => {
  const time = new FakeTime();
  try {
    const cases: [string, () => Response][] = [
      ["status 0", () => ({ status: 0 }) as Response],
      [
        "200 error body",
        () => new Response('{"error":"boom"}', { status: 200 }),
      ],
      ["500", () => new Response("x", { status: 500 })],
    ];
    for (const [name, respond] of cases) {
      const s = await setup(respond);
      let settled = 0;
      const states = ["pending", "pending"];
      const all = [s.f(WD), s.f(WD)].map((p, index) =>
        p.then(() => {
          states[index] = "fulfilled";
          settled++;
        }, () => {
          states[index] = "rejected";
          settled++;
        })
      );
      for (let ticks = 0; settled < 2 && ticks < 1000; ticks++) {
        await time.tickAsync(1);
      }
      assertEquals(settled, 2, `${name}: ${JSON.stringify(states)}`);
      await Promise.all(all);
      assertEquals(s.stats.stored, 0);
    }
  } finally {
    time.restore();
  }
});
