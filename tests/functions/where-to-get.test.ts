import { assert, assertEquals } from "jsr:@std/assert@1";
import { HttpError } from "../../supabase/functions/_shared/utils.ts";
import { BOOKSEFER_PLACE } from "../../supabase/functions/_shared/booksefer.ts";
import { GOLDMUND_PLACE } from "../../supabase/functions/_shared/goldmund.ts";
import {
  createHandler,
  lookupTlvLibraries,
} from "../../supabase/functions/where-to-get/index.ts";

type CacheRow = {
  key: string;
  status: "ok" | "unknown";
  places: unknown[];
  url?: string | null;
  fetched_at: string;
};
type CatalogRow = {
  source: string;
  items: Array<[string, string]>;
  fetched_at: string | null;
};
type State = {
  editions: Map<number, { title: string; author: string | null }>;
  cache: Map<string, CacheRow>;
  lookups: Array<{ user_id: string; at: string }>;
  cacheWrites: number;
  catalog: CatalogRow | null;
  catalogWrites: number;
  claimResult: boolean;
  claimCalls: number;
  admissionCalls: number;
  requests: Array<Record<string, unknown>>;
};

class Query {
  #mode = "select";
  #filters: Array<[string, string, unknown]> = [];
  #value: Record<string, unknown> | null = null;
  #count = false;
  #columns = "";

  constructor(private state: State, private table: string) {}
  select(columns?: string, options?: { count?: string; head?: boolean }) {
    this.#columns = columns ?? "";
    this.#count = options?.count === "exact";
    return this;
  }
  eq(column: string, value: unknown) {
    this.#filters.push(["eq", column, value]);
    return this;
  }
  gte(column: string, value: unknown) {
    this.#filters.push(["gte", column, value]);
    return this;
  }
  lt(column: string, value: unknown) {
    this.#filters.push(["lt", column, value]);
    return this;
  }
  is(column: string, value: unknown) {
    this.#filters.push(["is", column, value]);
    return this;
  }
  gt(column: string, value: unknown) {
    this.#filters.push(["gt", column, value]);
    return this;
  }
  limit(_count: number) {
    return this;
  }
  delete() {
    this.#mode = "delete";
    return this;
  }
  insert(value: Record<string, unknown>) {
    this.#mode = "insert";
    this.#value = value;
    return this;
  }
  upsert(value: Record<string, unknown>) {
    this.#mode = "upsert";
    this.#value = value;
    return this;
  }
  maybeSingle() {
    return Promise.resolve(this.#run(true));
  }
  then(
    resolve: (value: unknown) => unknown,
    reject?: (reason: unknown) => unknown,
  ) {
    return Promise.resolve(this.#run(false)).then(resolve, reject);
  }
  #matches(row: Record<string, unknown>) {
    return this.#filters.every(([operator, column, value]) => {
      if (operator === "eq") return row[column] === value;
      if (operator === "is") return (row[column] ?? null) === value;
      if (operator === "gt") return String(row[column]) > String(value);
      if (operator === "gte") return String(row[column]) >= String(value);
      return String(row[column]) < String(value);
    });
  }
  #run(single: boolean) {
    if (this.table === "editions") {
      const id = this.#filters.find((filter) => filter[1] === "simania_id")
        ?.[2] as number;
      return { data: this.state.editions.get(id) ?? null, error: null };
    }
    if (this.table === "stock_cache") {
      if (this.#mode === "upsert") {
        const row = this.#value as CacheRow;
        this.state.cache.set(row.key, row);
        this.state.cacheWrites++;
        return { data: null, error: null };
      }
      const key = this.#filters.find((filter) => filter[1] === "key")
        ?.[2] as string;
      return { data: this.state.cache.get(key) ?? null, error: null };
    }
    if (this.table === "stock_requests") {
      if (this.#mode === "insert") {
        this.state.requests.push({
          ...this.#value,
          requested_at: new Date(currentTime).toISOString(),
        });
        return { data: null, error: null };
      }
      if (this.#mode === "delete") {
        this.state.requests = this.state.requests.filter((row) =>
          !this.#matches(row)
        );
        return { data: null, error: null };
      }
      return {
        data: this.state.requests.filter((row) => this.#matches(row)),
        error: null,
      };
    }
    if (this.table === "store_catalogs") {
      if (this.#mode === "upsert") {
        this.state.catalog = this.#value as CatalogRow;
        this.state.catalogWrites++;
        return { data: null, error: null };
      }
      if (!this.state.catalog) return { data: null, error: null };
      return this.#columns === "fetched_at"
        ? { data: { fetched_at: this.state.catalog.fetched_at }, error: null }
        : { data: this.state.catalog, error: null };
    }
    if (this.#mode === "insert") {
      this.state.lookups.push({
        user_id: String(this.#value?.user_id),
        at: new Date(currentTime).toISOString(),
      });
      return { data: null, error: null };
    }
    if (this.#mode === "delete") {
      this.state.lookups = this.state.lookups.filter((row) =>
        !this.#matches(row)
      );
      return { data: null, error: null };
    }
    const rows = this.state.lookups.filter((row) => this.#matches(row));
    return single
      ? { data: rows[0] ?? null, error: null }
      : { data: null, count: this.#count ? rows.length : null, error: null };
  }
}

let currentTime = Date.parse("2026-12-27T10:00:00Z");

function state(ids = [101]): State {
  return {
    editions: new Map(
      ids.map((
        id,
      ) => [id, { title: `ספר לדוגמה ${id}`, author: "נועה בדויה" }]),
    ),
    cache: new Map(),
    lookups: [],
    cacheWrites: 0,
    catalog: null,
    catalogWrites: 0,
    claimResult: false,
    claimCalls: 0,
    admissionCalls: 0,
    requests: [],
  };
}

function database(value: State) {
  return {
    from: (table: string) => new Query(value, table),
    rpc: (name: string, args: { p_user_id?: string; p_source?: string }) => {
      if (name === "claim_store_catalog_refresh") {
        assertEquals(args.p_source, "goldmund");
        value.claimCalls++;
        return Promise.resolve({ data: value.claimResult, error: null });
      }
      assertEquals(name, "acquire_stock_lookup");
      value.admissionCalls++;
      const tenMinutesAgo = new Date(currentTime - 10 * 60 * 1000)
        .toISOString();
      const oneMinuteAgo = new Date(currentTime - 60 * 1000).toISOString();
      const userCount =
        value.lookups.filter((row) =>
          row.user_id === args.p_user_id && row.at >= tenMinutesAgo
        ).length;
      const globalCount =
        value.lookups.filter((row) => row.at >= oneMinuteAgo).length;
      if (userCount >= 20 || globalCount >= 30) {
        return Promise.resolve({ data: false, error: null });
      }
      value.lookups.push({
        user_id: String(args.p_user_id),
        at: new Date(currentTime).toISOString(),
      });
      return Promise.resolve({ data: true, error: null });
    },
  };
}

function request(simaniaId: unknown = 101, source?: unknown) {
  return new Request("http://local/where-to-get", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: "Bearer test",
    },
    body: JSON.stringify({
      simania_id: simaniaId,
      ...(source === undefined ? {} : { source }),
    }),
  });
}

function searchResponse(title = "ספר לדוגמה 101") {
  return Response.json({
    docs: [{
      pnx: {
        display: { title: [title], creator: ["בדויה, נועה"], contributor: [] },
      },
      delivery: {
        holding: [{
          libraryCode: "SZ",
          mainLocation: "מרכזית",
          subLocation: "השאלה",
          availabilityStatus: "available",
        }],
      },
    }],
  });
}

Deno.test("where-to-get fetches token and stock with the honest user agent, then caches", async () => {
  currentTime = Date.parse("2026-12-27T10:00:00Z");
  const value = state();
  const calls: Array<{ url: string; userAgent: string | null }> = [];
  const fetcher =
    (async (input: string | URL | Request, init?: RequestInit) => {
      calls.push({
        url: String(input),
        userAgent: new Headers(init?.headers).get("User-Agent"),
      });
      return calls.length === 1
        ? Response.json("synthetic-jwt")
        : searchResponse();
    }) as typeof fetch;
  const handler = createHandler({
    requireUser: async () => "user-one",
    serviceClient: () => database(value) as never,
    fetch: fetcher,
    now: () => currentTime,
  });

  const first = await handler(request());
  assertEquals(first.status, 200);
  const payload = await first.json();
  assertEquals(payload.status, "ok");
  assertEquals(payload.places.map((place: { code: string }) => place.code), [
    "SZ",
  ]);
  assertEquals(calls.length, 2);
  assert(
    calls.every((call) =>
      call.userAgent ===
        "BookNook/1.0 (personal reading app; on-demand availability lookup)"
    ),
  );
  assertEquals(
    new URL(calls[0].url).searchParams.get("viewId"),
    "972SZA_INST:972SZA",
  );
  const search = new URL(calls[1].url).searchParams;
  assert(search.get("q")?.startsWith("title,contains,"));
  assertEquals(search.get("mode"), "advanced");
  assertEquals(value.cacheWrites, 1);

  const second = await handler(request());
  assertEquals((await second.json()).status, "ok");
  assertEquals(calls.length, 2);
});

Deno.test("where-to-get reuses a guest token for another uncached lookup", async () => {
  currentTime = Date.parse("2026-12-27T10:00:00Z");
  const value = state([101, 102]);
  const calls: Array<{ url: string; authorization: string | null }> = [];
  const fetcher =
    (async (input: string | URL | Request, init?: RequestInit) => {
      calls.push({
        url: String(input),
        authorization: new Headers(init?.headers).get("Authorization"),
      });
      if (calls.length === 1) return Response.json("synthetic-jwt");
      return searchResponse(
        calls.length === 2 ? "ספר לדוגמה 101" : "ספר לדוגמה 102",
      );
    }) as typeof fetch;
  const handler = createHandler({
    requireUser: async () => "user-one",
    serviceClient: () => database(value) as never,
    fetch: fetcher,
    now: () => currentTime,
  });
  assertEquals((await (await handler(request(101))).json()).status, "ok");
  currentTime += 29 * 60 * 1000;
  const second = await handler(request(102));
  assertEquals((await second.json()).status, "ok");
  assertEquals(calls.length, 3);
  assert(new URL(calls[2].url).pathname.endsWith("/primaws/rest/pub/pnxs"));
  assertEquals(calls[2].authorization, "Bearer synthetic-jwt");
});

Deno.test("where-to-get bounds a hanging lookup (short timeout override)", async () => {
  currentTime = Date.parse("2026-12-27T10:00:00Z");
  const value = state();
  let calls = 0;
  const fetcher =
    (async (_input: string | URL | Request, init?: RequestInit) => {
      calls++;
      if (calls === 1) return Response.json("synthetic-jwt");
      return await new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener(
          "abort",
          () => reject(new DOMException("Aborted", "AbortError")),
        );
      });
    }) as typeof fetch;
  const handler = createHandler({
    requireUser: async () => "user-one",
    serviceClient: () => database(value) as never,
    fetch: fetcher,
    now: () => currentTime,
    lookupTimeoutMs: 40,
  });
  const started = performance.now();
  const response = await handler(request());
  assert(performance.now() - started < 500);
  assertEquals((await response.json()).status, "unknown");
});

Deno.test("where-to-get treats upstream errors as unknown and caches them for only ten minutes", async () => {
  currentTime = Date.parse("2026-12-27T10:00:00Z");
  const value = state();
  let calls = 0;
  const fetcher = (async () => {
    calls++;
    return calls === 1
      ? Response.json("synthetic-jwt")
      : new Response("failure", { status: 500 });
  }) as typeof fetch;
  const handler = createHandler({
    requireUser: async () => "user-one",
    serviceClient: () => database(value) as never,
    fetch: fetcher,
    now: () => currentTime,
  });
  assertEquals((await (await handler(request())).json()).status, "unknown");
  assertEquals(calls, 2);
  currentTime += 9 * 60 * 1000;
  await handler(request());
  assertEquals(calls, 2);
  currentTime += 2 * 60 * 1000;
  await handler(request());
  assertEquals(calls, 3);
});

Deno.test("where-to-get treats malformed upstream JSON as unknown", async () => {
  currentTime = Date.parse("2026-12-27T10:00:00Z");
  const value = state();
  let calls = 0;
  const fetcher = (async () => {
    calls++;
    return calls === 1
      ? Response.json("synthetic-jwt")
      : new Response("not-json", {
        headers: { "content-type": "application/json" },
      });
  }) as typeof fetch;
  const response = await createHandler({
    requireUser: async () => "user-one",
    serviceClient: () => database(value) as never,
    fetch: fetcher,
    now: () => currentTime,
  })(request());
  assertEquals((await response.json()).status, "unknown");
});

Deno.test("where-to-get treats search documents with missing fields as unknown", async () => {
  currentTime = Date.parse("2026-12-27T10:00:00Z");
  const value = state();
  let calls = 0;
  const fetcher = (async () => {
    calls++;
    return calls === 1
      ? Response.json("synthetic-jwt")
      : Response.json({ docs: [{}] });
  }) as typeof fetch;
  const response = await createHandler({
    requireUser: async () => "user-one",
    serviceClient: () => database(value) as never,
    fetch: fetcher,
    now: () => currentTime,
  })(request());
  assertEquals((await response.json()).status, "unknown");
  assertEquals(value.cache.get("tlv:101")?.status, "unknown");
});

Deno.test("where-to-get rejects the twenty-first uncached user lookup without fetching", async () => {
  currentTime = Date.parse("2026-12-27T10:00:00Z");
  const value = state();
  value.lookups = Array.from({ length: 20 }, () => ({
    user_id: "user-one",
    at: new Date(currentTime - 1000).toISOString(),
  }));
  let calls = 0;
  const response = await createHandler({
    requireUser: async () => "user-one",
    serviceClient: () => database(value) as never,
    fetch: (async () => {
      calls++;
      return Response.json("unused");
    }) as typeof fetch,
    now: () => currentTime,
  })(request());
  assertEquals((await response.json()).status, "unknown");
  assertEquals(calls, 0);
  assertEquals(value.cacheWrites, 0);
});

Deno.test("where-to-get handles unknown editions, invalid input, and missing auth", async () => {
  currentTime = Date.parse("2026-12-27T10:00:00Z");
  const value = state([]);
  let calls = 0;
  const base = {
    serviceClient: () => database(value) as never,
    fetch: (async () => {
      calls++;
      return Response.json("unused");
    }) as typeof fetch,
    now: () => currentTime,
  };
  const handler = createHandler({
    ...base,
    requireUser: async () => "user-one",
  });
  assertEquals((await handler(request())).status, 200);
  assertEquals(calls, 0);
  assertEquals((await handler(request(0))).status, 400);
  assertEquals((await handler(request(1.5))).status, 400);

  const unauthenticated = createHandler({
    ...base,
    requireUser: async () => {
      throw new HttpError(401, "Authentication required.");
    },
  });
  assertEquals((await unauthenticated(request())).status, 401);
});

Deno.test("where-to-get accepts documents that omit creator, contributor or holdings", async () => {
  currentTime = Date.parse("2026-12-27T10:00:00Z");
  const value = state();
  const available = {
    mainLocation: "סניף",
    subLocation: "השאלה",
    availabilityStatus: "available",
  };
  let calls = 0;
  const fetcher = (async () => {
    calls++;
    if (calls === 1) return Response.json("synthetic-jwt");
    return Response.json({
      docs: [
        {
          pnx: {
            display: { title: ["ספר לדוגמה 101"], creator: ["בדויה, נועה"] },
          },
          delivery: { holding: [{ ...available, libraryCode: "SZ" }] },
        },
        {
          pnx: {
            display: {
              title: ["ספר לדוגמה 101"],
              contributor: ["בדויה, נועה, translator"],
            },
          },
          delivery: { holding: [{ ...available, libraryCode: "BB" }] },
        },
        { pnx: { display: { title: ["ספר אחר לגמרי"] } }, delivery: {} },
        { pnx: { display: { title: ["ספר שלישי"] } } },
      ],
    });
  }) as typeof fetch;
  const response = await createHandler({
    requireUser: async () => "user-one",
    serviceClient: () => database(value) as never,
    fetch: fetcher,
    now: () => currentTime,
  })(request());
  const payload = await response.json();
  assertEquals(payload.status, "ok");
  assertEquals(
    payload.places.map((place: { code: string }) => place.code),
    ["SZ", "BB"],
  );
});

Deno.test("where-to-get treats null holdings, delivery and credits as absent", async () => {
  currentTime = Date.parse("2026-12-27T10:00:00Z");
  const value = state();
  let calls = 0;
  const fetcher = (async () => {
    calls++;
    if (calls === 1) return Response.json("synthetic-jwt");
    return Response.json({
      docs: [
        {
          pnx: {
            display: { title: ["ספר לדוגמה 101"], creator: ["בדויה, נועה"] },
          },
          delivery: { holding: null },
        },
        {
          pnx: {
            display: {
              title: ["ספר לדוגמה 101"],
              creator: null,
              contributor: null,
            },
          },
          delivery: null,
        },
        {
          pnx: { display: { title: null, creator: ["בדויה, נועה"] } },
          delivery: { holding: [] },
        },
        {
          pnx: {
            display: { title: ["ספר לדוגמה 101"], creator: ["בדויה, נועה"] },
          },
          delivery: {
            holding: [{
              libraryCode: "SZ",
              mainLocation: "סניף",
              subLocation: "השאלה",
              availabilityStatus: "available",
            }],
          },
        },
      ],
    });
  }) as typeof fetch;
  const response = await createHandler({
    requireUser: async () => "user-one",
    serviceClient: () => database(value) as never,
    fetch: fetcher,
    now: () => currentTime,
  })(request());
  const payload = await response.json();
  assertEquals(payload.status, "ok");
  assertEquals(
    payload.places.map((place: { code: string }) => place.code),
    ["SZ"],
  );
});

Deno.test("where-to-get treats wrongly typed credits as unknown", async () => {
  currentTime = Date.parse("2026-12-27T10:00:00Z");
  const value = state();
  let calls = 0;
  const fetcher = (async () => {
    calls++;
    return calls === 1 ? Response.json("synthetic-jwt") : Response.json({
      docs: [{ pnx: { display: { title: ["ספר לדוגמה 101"], creator: 7 } } }],
    });
  }) as typeof fetch;
  const response = await createHandler({
    requireUser: async () => "user-one",
    serviceClient: () => database(value) as never,
    fetch: fetcher,
    now: () => currentTime,
  })(request());
  assertEquals((await response.json()).status, "unknown");
});

Deno.test("where-to-get bounds a stalled response body (short timeout override)", async () => {
  currentTime = Date.parse("2026-12-27T10:00:00Z");
  const value = state();
  let calls = 0;
  let cancelled = false;
  const fetcher = (async () => {
    calls++;
    if (calls === 1) return Response.json("synthetic-jwt");
    // Headers arrive at once; the body sends one chunk and then stalls.
    const stalled = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"docs":['));
      },
      cancel() {
        cancelled = true;
      },
    });
    return new Response(stalled, {
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  const started = performance.now();
  const response = await createHandler({
    requireUser: async () => "user-one",
    serviceClient: () => database(value) as never,
    fetch: fetcher,
    now: () => currentTime,
    lookupTimeoutMs: 60,
  })(request());
  assert(performance.now() - started < 500);
  assertEquals((await response.json()).status, "unknown");
  assertEquals(value.cache.get("tlv:101")?.status, "unknown");
  assert(cancelled);
});

Deno.test("where-to-get drops a guest token that the search rejects", async () => {
  currentTime = Date.parse("2026-12-27T10:00:00Z");
  const value = state([101, 102]);
  const paths: string[] = [];
  const fetcher = (async (input: string | URL | Request) => {
    const path = new URL(String(input)).pathname;
    paths.push(path);
    if (path.endsWith("/guestJwt")) return Response.json("synthetic-jwt");
    return paths.length === 2
      ? new Response("expired", { status: 401 })
      : searchResponse("ספר לדוגמה 102");
  }) as typeof fetch;
  const handler = createHandler({
    requireUser: async () => "user-one",
    serviceClient: () => database(value) as never,
    fetch: fetcher,
    now: () => currentTime,
  });
  assertEquals((await (await handler(request(101))).json()).status, "unknown");
  currentTime += 60 * 1000;
  assertEquals((await (await handler(request(102))).json()).status, "ok");
  assertEquals(paths.length, 4);
  assert(paths[2].endsWith("/guestJwt"));
});

async function searchParamsFor(book: { title: string; author: string | null }) {
  const urls: string[] = [];
  let tokens = 0;
  const fetcher = (async (input: string | URL | Request) => {
    const url = String(input);
    urls.push(url);
    if (url.includes("/guestJwt")) {
      tokens++;
      return Response.json("synthetic-jwt");
    }
    return Response.json({ docs: [] });
  }) as typeof fetch;
  await lookupTlvLibraries(book, fetcher);
  assertEquals(urls.length, 2);
  await lookupTlvLibraries(book, fetcher);
  assertEquals(urls.length, 3);
  assertEquals(tokens, 1);
  assertEquals(urls[1], urls[2]);
  return new URL(urls[1]).searchParams;
}

Deno.test("where-to-get searches by title and creator fields in advanced mode", async () => {
  const search = await searchParamsFor({
    title: "ספר לדוגמה",
    author: "נועה בדויה",
  });
  assertEquals(
    search.get("q"),
    "title,contains,ספר לדוגמה,AND;creator,contains,בדויה,AND",
  );
  assertEquals(search.get("mode"), "advanced");
  assertEquals(search.get("limit"), "20");
});

Deno.test("where-to-get removes edition tags from the encoded Primo title query", async () => {
  const book = {
    title: "כותרת בדויה [מהדורת 1999]",
    author: "נועה בדויה (בדוייה)",
  };
  const urls: string[] = [];
  let calls = 0;
  const fetcher = (async (input: string | URL | Request) => {
    urls.push(String(input));
    calls++;
    return calls === 1
      ? Response.json("synthetic-jwt")
      : Response.json({ docs: [] });
  }) as typeof fetch;

  await lookupTlvLibraries(book, fetcher);

  const url = urls[1];
  assert(url.includes("title%2Ccontains%2C"));
  assert(url.includes(encodeURIComponent("כותרת בדויה").replace("%20", "+")));
  assertEquals(url.includes("%5B"), false);
  assertEquals(url.includes(encodeURIComponent("מהדורת")), false);
});

Deno.test("where-to-get keeps an inner geresh in the creator clause", async () => {
  const search = await searchParamsFor({
    title: "ספר לדוגמה",
    author: "נועה ג'דויה",
  });
  assertEquals(
    search.get("q"),
    "title,contains,ספר לדוגמה,AND;creator,contains,ג'דויה,AND",
  );
});

Deno.test("where-to-get strips query separators from the title and author word", async () => {
  const search = await searchParamsFor({
    title: "ספר,לדוגמה;שני",
    author: "נועה בדויה;",
  });
  assertEquals(
    search.get("q"),
    "title,contains,ספר לדוגמה שני,AND;creator,contains,בדויה ,AND",
  );
});

Deno.test("where-to-get omits the creator clause without a usable author", async () => {
  for (const author of [null, "", "נועה ב'"]) {
    const search = await searchParamsFor({ title: "ספר לדוגמה", author });
    assertEquals(search.get("q"), "title,contains,ספר לדוגמה,AND");
    assertEquals(search.get("mode"), "advanced");
    assertEquals(search.get("limit"), "20");
  }
});

Deno.test("where-to-get rejects an unknown source and defaults to TLV", async () => {
  currentTime = Date.parse("2026-12-28T10:00:00Z");
  const value = state();
  const handler = createHandler({
    requireUser: async () => "user-one",
    serviceClient: () => database(value) as never,
    lookup: async () => ({ status: "ok", places: [] }),
    now: () => currentTime,
  });
  assertEquals((await handler(request(101, "other"))).status, 400);
  const response = await handler(request());
  assertEquals(await response.json(), {
    source: "tlv-libraries",
    status: "ok",
    places: [],
  });
});

Deno.test("where-to-get serves an evrit cache hit without admission or lookup", async () => {
  currentTime = Date.parse("2026-12-28T10:00:00Z");
  const value = state();
  value.cache.set("evrit:101", {
    key: "evrit:101",
    status: "ok",
    places: [],
    url: "https://www.e-vrit.co.il/product/7101/",
    fetched_at: new Date(currentTime - 60_000).toISOString(),
  });
  let lookups = 0;
  const response = await createHandler({
    requireUser: async () => "user-one",
    serviceClient: () => database(value) as never,
    lookupEvrit: async () => {
      lookups++;
      return { status: "ok", url: null };
    },
    now: () => currentTime,
  })(request(101, "evrit"));
  assertEquals(await response.json(), {
    source: "evrit",
    status: "ok",
    places: [],
    url: "https://www.e-vrit.co.il/product/7101/",
  });
  assertEquals(value.admissionCalls, 0);
  assertEquals(lookups, 0);
});

Deno.test("where-to-get admits, resolves, and caches an evrit miss with its URL", async () => {
  currentTime = Date.parse("2026-12-28T10:01:00Z");
  const value = state();
  let lookups = 0;
  const url = "https://www.e-vrit.co.il/product/7102/";
  const response = await createHandler({
    requireUser: async () => "user-one",
    serviceClient: () => database(value) as never,
    lookupEvrit: async () => {
      lookups++;
      return { status: "ok", url };
    },
    now: () => currentTime,
  })(request(101, "evrit"));
  assertEquals((await response.json()).url, url);
  assertEquals(value.admissionCalls, 1);
  assertEquals(lookups, 1);
  assertEquals(value.cache.get("evrit:101")?.url, url);
  assertEquals(value.cache.get("evrit:101")?.places, []);
});

Deno.test("where-to-get does not resolve or cache evrit when admission is rejected", async () => {
  currentTime = Date.parse("2026-12-28T10:02:00Z");
  const value = state();
  value.lookups = Array.from({ length: 20 }, () => ({
    user_id: "user-one",
    at: new Date(currentTime).toISOString(),
  }));
  let lookups = 0;
  const response = await createHandler({
    requireUser: async () => "user-one",
    serviceClient: () => database(value) as never,
    lookupEvrit: async () => {
      lookups++;
      return { status: "ok", url: null };
    },
    now: () => currentTime,
  })(request(101, "evrit"));
  assertEquals(await response.json(), {
    source: "evrit",
    status: "unknown",
    places: [],
    url: null,
  });
  assertEquals(lookups, 0);
  assertEquals(value.cacheWrites, 0);
});

function syntheticCatalog(match = true): Array<[string, string]> {
  const items: Array<[string, string]> = Array.from(
    { length: 1000 },
    (_, index) => [`כותרת מומצאת ${index}`, "יוצר בדוי"],
  );
  if (match) items[0] = ["ספר לדוגמה 101", "בדויה, נועה"];
  return items;
}

Deno.test("where-to-get uses a fresh Goldmund catalog without claim, fetch, or admission", async () => {
  currentTime = Date.parse("2026-12-28T11:00:00Z");
  const value = state();
  value.catalog = {
    source: "goldmund",
    items: syntheticCatalog(),
    fetched_at: new Date(currentTime - 60_000).toISOString(),
  };
  let fetches = 0;
  const response = await createHandler({
    requireUser: async () => "user-one",
    serviceClient: () => database(value) as never,
    fetch: (async () => {
      fetches++;
      return Response.json([]);
    }) as typeof fetch,
    now: () => currentTime,
  })(request(101, "goldmund"));
  assertEquals((await response.json()).places, [GOLDMUND_PLACE]);
  assertEquals(value.claimCalls, 0);
  assertEquals(value.admissionCalls, 0);
  assertEquals(fetches, 0);
});

Deno.test("where-to-get refreshes a stale Goldmund catalog after winning the claim", async () => {
  currentTime = Date.parse("2026-12-28T12:00:00Z");
  const value = state();
  value.catalog = {
    source: "goldmund",
    items: syntheticCatalog(false),
    fetched_at: new Date(currentTime - 25 * 60 * 60 * 1000).toISOString(),
  };
  value.claimResult = true;
  let userAgent: string | null = null;
  const response = await createHandler({
    requireUser: async () => "user-one",
    serviceClient: () => database(value) as never,
    fetch: (async (_input, init) => {
      userAgent = new Headers(init?.headers).get("User-Agent");
      return Response.json(
        syntheticCatalog().map(([title, author]) => ({ title, author })),
      );
    }) as typeof fetch,
    now: () => currentTime,
  })(request(101, "goldmund"));
  assertEquals((await response.json()).places, [GOLDMUND_PLACE]);
  assertEquals(value.claimCalls, 1);
  assertEquals(value.catalogWrites, 1);
  assertEquals(
    userAgent,
    "BookNook/1.0 (personal reading app; on-demand availability lookup)",
  );
  assertEquals(value.admissionCalls, 0);
});

Deno.test("where-to-get uses stale Goldmund items when the claim is lost", async () => {
  currentTime = Date.parse("2026-12-28T13:00:00Z");
  const value = state();
  value.catalog = {
    source: "goldmund",
    items: syntheticCatalog(),
    fetched_at: new Date(currentTime - 26 * 60 * 60 * 1000).toISOString(),
  };
  let fetches = 0;
  const response = await createHandler({
    requireUser: async () => "user-one",
    serviceClient: () => database(value) as never,
    fetch: (async () => {
      fetches++;
      return Response.json([]);
    }) as typeof fetch,
    now: () => currentTime,
  })(request(101, "goldmund"));
  assertEquals((await response.json()).status, "ok");
  assertEquals(fetches, 0);
  assertEquals(value.admissionCalls, 0);
});

Deno.test("where-to-get keeps old Goldmund items after refresh failure", async () => {
  currentTime = Date.parse("2026-12-28T14:00:00Z");
  const value = state();
  value.catalog = {
    source: "goldmund",
    items: syntheticCatalog(),
    fetched_at: new Date(currentTime - 27 * 60 * 60 * 1000).toISOString(),
  };
  value.claimResult = true;
  const response = await createHandler({
    requireUser: async () => "user-one",
    serviceClient: () => database(value) as never,
    fetch: (async () =>
      new Response("failure", { status: 500 })) as typeof fetch,
    now: () => currentTime,
  })(request(101, "goldmund"));
  assertEquals((await response.json()).status, "ok");
  assertEquals(value.catalogWrites, 0);
  assertEquals(value.admissionCalls, 0);
});

Deno.test("where-to-get returns unknown when Goldmund refresh fails without old items", async () => {
  currentTime = Date.parse("2026-12-28T15:00:00Z");
  const value = state();
  value.claimResult = true;
  const response = await createHandler({
    requireUser: async () => "user-one",
    serviceClient: () => database(value) as never,
    fetch: (async () =>
      new Response("failure", { status: 500 })) as typeof fetch,
    now: () => currentTime,
  })(request(101, "goldmund"));
  assertEquals(await response.json(), {
    source: "goldmund",
    status: "unknown",
    places: [],
  });
  assertEquals(value.admissionCalls, 0);
});

function queuedHandler(value: State) {
  return createHandler({
    requireUser: async () => "user-one",
    serviceClient: () => database(value) as never,
    fetch: (async () => {
      throw new Error("the function must not call the catalogs");
    }) as typeof fetch,
    now: () => currentTime,
  });
}

function openRequest(key: string, ageMs: number) {
  return {
    key,
    requested_at: new Date(currentTime - ageMs).toISOString(),
  };
}

Deno.test("where-to-get serves a queued source from cache without insert or admission", async () => {
  currentTime = Date.parse("2026-12-28T16:00:00Z");
  const value = state();
  value.cache.set("haifa:101", {
    key: "haifa:101",
    status: "ok",
    places: [],
    fetched_at: new Date(currentTime - 60_000).toISOString(),
  });
  const response = await queuedHandler(value)(request(101, "haifa-libraries"));
  assertEquals(await response.json(), {
    source: "haifa-libraries",
    status: "ok",
    places: [],
  });
  assertEquals(value.requests.length, 0);
  assertEquals(value.admissionCalls, 0);
});

Deno.test("where-to-get answers pending for a recent open request without admission", async () => {
  currentTime = Date.parse("2026-12-28T16:00:00Z");
  const value = state();
  value.requests.push(openRequest("haifa:101", 60_000));
  const response = await queuedHandler(value)(request(101, "haifa-libraries"));
  assertEquals((await response.json()).status, "pending");
  assertEquals(value.requests.length, 1);
  assertEquals(value.admissionCalls, 0);
});

Deno.test("where-to-get queues a miss after admission", async () => {
  currentTime = Date.parse("2026-12-28T16:00:00Z");
  const value = state();
  const response = await queuedHandler(value)(request(101, "haifa-libraries"));
  assertEquals(await response.json(), {
    source: "haifa-libraries",
    status: "pending",
    places: [],
  });
  assertEquals(value.admissionCalls, 1);
  assertEquals(value.requests, [{
    key: "haifa:101",
    source: "haifa-libraries",
    simania_id: 101,
    title: "ספר לדוגמה 101",
    author: "נועה בדויה",
    requested_at: new Date(currentTime).toISOString(),
  }]);
  assertEquals(value.cacheWrites, 0);
});

Deno.test("where-to-get queues nothing when admission is rejected", async () => {
  currentTime = Date.parse("2026-12-28T16:00:00Z");
  const value = state();
  value.lookups = Array.from({ length: 20 }, () => ({
    user_id: "user-one",
    at: new Date(currentTime).toISOString(),
  }));
  const response = await queuedHandler(value)(request(101, "haifa-libraries"));
  assertEquals((await response.json()).status, "unknown");
  assertEquals(value.requests.length, 0);
  assertEquals(value.cacheWrites, 0);
});

Deno.test("where-to-get queues again when the open request is older than two minutes", async () => {
  currentTime = Date.parse("2026-12-28T16:00:00Z");
  const value = state();
  value.requests.push(openRequest("haifa:101", 3 * 60_000));
  const response = await queuedHandler(value)(request(101, "haifa-libraries"));
  assertEquals((await response.json()).status, "pending");
  assertEquals(value.requests.length, 2);
  assertEquals(value.admissionCalls, 1);
});

Deno.test("where-to-get queues Tirat under its own key", async () => {
  currentTime = Date.parse("2026-12-28T16:00:00Z");
  const value = state();
  value.requests.push(openRequest("haifa:101", 60_000));
  const response = await queuedHandler(value)(request(101, "tirat-library"));
  assertEquals((await response.json()).source, "tirat-library");
  assertEquals(value.requests[1].key, "tirat:101");
});

Deno.test("where-to-get queues nothing for the default source", async () => {
  currentTime = Date.parse("2026-12-28T16:00:00Z");
  const value = state();
  const response = await createHandler({
    requireUser: async () => "user-one",
    serviceClient: () => database(value) as never,
    lookup: async () => ({ status: "ok", places: [] }),
    now: () => currentTime,
  })(request());
  assertEquals((await response.json()).source, "tlv-libraries");
  assertEquals(value.requests.length, 0);
  assertEquals(value.cacheWrites, 1);
});

Deno.test("where-to-get queues simania-stores miss under simstores:<id> after admission", async () => {
  currentTime = Date.parse("2026-12-28T17:00:00Z");
  const value = state();
  const response = await queuedHandler(value)(request(101, "simania-stores"));
  assertEquals(await response.json(), {
    source: "simania-stores",
    status: "pending",
    places: [],
  });
  assertEquals(value.admissionCalls, 1);
  assertEquals(value.requests, [{
    key: "simstores:101",
    source: "simania-stores",
    simania_id: 101,
    title: "ספר לדוגמה 101",
    author: "נועה בדויה",
    requested_at: new Date(currentTime).toISOString(),
  }]);
  assertEquals(value.cacheWrites, 0);
});

Deno.test("where-to-get answers pending for an open simania-stores request without admission", async () => {
  currentTime = Date.parse("2026-12-28T17:01:00Z");
  const value = state();
  value.requests.push(openRequest("simstores:101", 60_000));
  const response = await queuedHandler(value)(request(101, "simania-stores"));
  assertEquals(await response.json(), {
    source: "simania-stores",
    status: "pending",
    places: [],
  });
  assertEquals(value.requests.length, 1);
  assertEquals(value.admissionCalls, 0);
});

Deno.test("where-to-get serves simania-stores from cache without insert or admission", async () => {
  currentTime = Date.parse("2026-12-28T17:02:00Z");
  const value = state();
  const place = {
    id: "neta",
    code: "NETA",
    name: "חנות לדוגמה",
    type: "store",
    address: "רחוב לדוגמה 5, חיפה",
    phone: "050-0000000",
    website: "https://simania.co.il/bookdetails.php?item_id=101",
    lat: 32.81,
    lng: 34.97,
  };
  value.cache.set("simstores:101", {
    key: "simstores:101",
    status: "ok",
    places: [place],
    fetched_at: new Date(currentTime - 60_000).toISOString(),
  });
  const response = await queuedHandler(value)(request(101, "simania-stores"));
  assertEquals(await response.json(), {
    source: "simania-stores",
    status: "ok",
    places: [place],
  });
  assertEquals(value.requests.length, 0);
  assertEquals(value.admissionCalls, 0);
});

Deno.test("where-to-get admits, looks up, and caches a booksefer miss", async () => {
  currentTime = Date.parse("2026-12-28T18:00:00Z");
  const value = state();
  const place = {
    ...BOOKSEFER_PLACE,
    website: "https://www.booksefer.co.il/index.php?dir=site&page=catalog&op=item&cs=901",
  };
  let lookups = 0;
  const response = await createHandler({
    requireUser: async () => "user-one",
    serviceClient: () => database(value) as never,
    lookupBooksefer: async () => {
      lookups++;
      return { status: "ok", places: [place] };
    },
    now: () => currentTime,
  })(request(101, "booksefer"));
  assertEquals(await response.json(), {
    source: "booksefer",
    status: "ok",
    places: [place],
  });
  assertEquals(value.admissionCalls, 1);
  assertEquals(lookups, 1);
  assertEquals(value.cacheWrites, 1);
  assertEquals(value.cache.get("booksefer:101")?.places, [place]);
});

Deno.test("where-to-get does not look up or cache booksefer when admission is rejected", async () => {
  currentTime = Date.parse("2026-12-28T18:01:00Z");
  const value = state();
  value.lookups = Array.from({ length: 20 }, () => ({
    user_id: "user-one",
    at: new Date(currentTime).toISOString(),
  }));
  let lookups = 0;
  const response = await createHandler({
    requireUser: async () => "user-one",
    serviceClient: () => database(value) as never,
    lookupBooksefer: async () => {
      lookups++;
      return { status: "ok", places: [BOOKSEFER_PLACE] };
    },
    now: () => currentTime,
  })(request(101, "booksefer"));
  assertEquals(await response.json(), {
    source: "booksefer",
    status: "unknown",
    places: [],
  });
  assertEquals(lookups, 0);
  assertEquals(value.cacheWrites, 0);
});

Deno.test("where-to-get serves a booksefer cache hit without admission or lookup", async () => {
  currentTime = Date.parse("2026-12-28T18:02:00Z");
  const value = state();
  const place = {
    ...BOOKSEFER_PLACE,
    website: "https://www.booksefer.co.il/index.php?dir=site&page=catalog&op=item&cs=902",
  };
  value.cache.set("booksefer:101", {
    key: "booksefer:101",
    status: "ok",
    places: [place],
    fetched_at: new Date(currentTime - 60_000).toISOString(),
  });
  let lookups = 0;
  const response = await createHandler({
    requireUser: async () => "user-one",
    serviceClient: () => database(value) as never,
    lookupBooksefer: async () => {
      lookups++;
      return { status: "ok", places: [] };
    },
    now: () => currentTime,
  })(request(101, "booksefer"));
  assertEquals(await response.json(), {
    source: "booksefer",
    status: "ok",
    places: [place],
  });
  assertEquals(value.admissionCalls, 0);
  assertEquals(lookups, 0);
});

function cachedOk(key: string, ageMs: number): CacheRow {
  return {
    key,
    status: "ok",
    places: [],
    fetched_at: new Date(currentTime - ageMs).toISOString(),
  };
}

Deno.test("where-to-get keeps a library ok answer for one hour", async () => {
  currentTime = Date.parse("2026-12-28T18:00:00Z");
  for (
    const [source, key] of [
      ["haifa-libraries", "haifa:101"],
      ["tirat-library", "tirat:101"],
    ]
  ) {
    const stale = state();
    stale.cache.set(key, cachedOk(key, 2 * 60 * 60 * 1000));
    const queued = await queuedHandler(stale)(request(101, source));
    assertEquals((await queued.json()).status, "pending");
    assertEquals(stale.requests.map((row) => row.key), [key]);

    const fresh = state();
    fresh.cache.set(key, cachedOk(key, 30 * 60 * 1000));
    const served = await queuedHandler(fresh)(request(101, source));
    assertEquals((await served.json()).status, "ok");
    assertEquals(fresh.requests.length, 0);
  }
});

Deno.test("where-to-get still serves a two hour old simania-stores answer", async () => {
  currentTime = Date.parse("2026-12-28T18:00:00Z");
  const value = state();
  value.cache.set(
    "simstores:101",
    cachedOk("simstores:101", 2 * 60 * 60 * 1000),
  );
  const response = await queuedHandler(value)(request(101, "simania-stores"));
  assertEquals((await response.json()).status, "ok");
  assertEquals(value.requests.length, 0);
});
