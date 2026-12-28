import { assert, assertEquals, assertRejects } from "jsr:@std/assert@1";
import { STOCK_USER_AGENT } from "../../supabase/functions/_shared/evrit.ts";
import {
  lookupSimaniaStores,
  parseSellers,
  SIMANIA_STORES,
  simaniaBookUrl,
} from "../../supabase/functions/_shared/simania-stores.ts";

function nextChunk(value: string): string {
  return `<script>self.__next_f.push([1,${JSON.stringify(value)}])</script>`;
}

function sellerPage(sellers: unknown[]): string {
  return nextChunk(`prefix{"initialSellers":${JSON.stringify(sellers)}}suffix`);
}

Deno.test("parseSellers joins chunks and parses strings and escapes", () => {
  const rows = [
    {
      userId: 148489,
      inStock: true,
      activityLevel: "active",
      sellerName: 'חנות "בדיקה"',
    },
    { userId: 24057, inStock: false, activityLevel: "inactive" },
  ];
  const data = `x{"initialSellers":${JSON.stringify(rows)}}y`;
  const split = data.indexOf("Sellers") + 4;
  assertEquals(
    parseSellers(
      nextChunk(data.slice(0, split)) + nextChunk(data.slice(split)),
    ),
    rows,
  );
  assertEquals(parseSellers(nextChunk("nothing here")), null);
  assertEquals(parseSellers(nextChunk('{"initialSellers":[]}')), []);
});

Deno.test("lookupSimaniaStores returns each active configured store once", async () => {
  let requestedUrl = "";
  let requestedUa = "";
  const fetcher: typeof fetch = (url, init) => {
    requestedUrl = String(url);
    requestedUa = new Headers(init?.headers).get("User-Agent") ?? "";
    return Promise.resolve(
      new Response(sellerPage([
        { userId: 148489, inStock: true, activityLevel: "active" },
        { userId: 148489, inStock: true, activityLevel: "active" },
      ])),
    );
  };

  const id = 987654321;
  const result = await lookupSimaniaStores(id, fetcher);
  assertEquals(result.status, "ok");
  assertEquals(result.places.map((place) => place.id), ["neta"]);
  assertEquals(result.places[0].website, simaniaBookUrl(id));
  assertEquals(requestedUrl, simaniaBookUrl(id));
  assertEquals(requestedUa, STOCK_USER_AGENT);
  assertEquals(SIMANIA_STORES[0].place.website, null);
});

Deno.test("lookupSimaniaStores filters unavailable and non-curated sellers", async () => {
  const fetcher: typeof fetch = () =>
    Promise.resolve(
      new Response(sellerPage([
        { userId: 24057, inStock: true, activityLevel: "inactive" },
        { userId: 41412, inStock: true, activityLevel: "recent" },
        { userId: 208586, inStock: false, activityLevel: "active" },
        {
          userId: 700001,
          inStock: true,
          activityLevel: "active",
          kind: "store",
        },
        {
          userId: 700002,
          inStock: true,
          activityLevel: "active",
          kind: "person",
        },
        {
          userId: 700003,
          inStock: true,
          activityLevel: "active",
          name: "Goldmund",
        },
      ])),
    );

  assertEquals(await lookupSimaniaStores(987654322, fetcher), {
    status: "ok",
    places: [],
  });
});

Deno.test("lookupSimaniaStores throws for HTTP and unrecognised pages", async () => {
  await assertRejects(() =>
    lookupSimaniaStores(
      987654323,
      (() =>
        Promise.resolve(
          new Response("blocked", { status: 403 }),
        )) as typeof fetch,
    )
  );
  await assertRejects(() =>
    lookupSimaniaStores(
      987654324,
      (() =>
        Promise.resolve(
          new Response(nextChunk("not book data")),
        )) as typeof fetch,
    )
  );
  await assertRejects(() =>
    lookupSimaniaStores(
      987654325,
      (() => new Promise<Response>(() => {})) as typeof fetch,
      { timeoutMs: 5 },
    )
  );
});

Deno.test("SIMANIA_STORES has the approved ordered store configuration", () => {
  assertEquals(SIMANIA_STORES.map(({ sellerId }) => sellerId), [
    148489,
    24057,
    41412,
    208586,
    293332,
  ]);
  assertEquals(SIMANIA_STORES.map(({ place }) => place.id), [
    "neta",
    "martef",
    "moby-dick",
    "mishar-hasefer",
    "karon",
  ]);
  assertEquals(new Set(SIMANIA_STORES.map(({ place }) => place.id)).size, 5);
  for (const { place } of SIMANIA_STORES) {
    assertEquals(place.type, "store");
    assertEquals(place.website, null);
    assert(place.lat >= 29 && place.lat <= 34);
    assert(place.lng >= 34 && place.lng <= 36);
  }
});
