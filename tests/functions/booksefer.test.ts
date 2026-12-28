import { assertEquals } from "jsr:@std/assert@1";
import { STOCK_USER_AGENT } from "../../supabase/functions/_shared/evrit.ts";
import {
  lookupBooksefer,
  parseBookseferResults,
} from "../../supabase/functions/_shared/booksefer.ts";

const BOOK = { title: "כוכב [מהדורה בדויה]", author: "נעמה דמיונית" };

function searchPage(results: string): string {
  return `<form action="index.php?dir=site&amp;page=search">חיפוש</form>${results}`;
}

function result(item: string, text: string, amp = "&amp;"): string {
  const href =
    `index.php?dir=site${amp}page=catalog${amp}op=item${amp}cs=${item}`;
  return `<a href="${href}"><div class="box-product__title extra">${text}</div></a>`;
}

Deno.test("parseBookseferResults parses both href forms and de-duplicates", () => {
  assertEquals(
    parseBookseferResults(searchPage(
      result("101", " כוכב &amp; ירח ") +
        result("102", "טקסט&nbsp;נוסף &ndash; בדיקה", "&") +
        result("101", "כפילות", "&"),
    )),
    [
      { item: "101", text: "כוכב & ירח" },
      { item: "102", text: "טקסט נוסף – בדיקה" },
    ],
  );
  assertEquals(parseBookseferResults("<main>not a search page</main>"), null);
  assertEquals(parseBookseferResults(searchPage("")), []);
});

Deno.test("lookupBooksefer returns the first matching in-stock item", async () => {
  let requestedUrl = "";
  let requestedUa = "";
  const fetcher: typeof fetch = (url, init) => {
    requestedUrl = String(url);
    requestedUa = new Headers(init?.headers).get("User-Agent") ?? "";
    return Promise.resolve(
      new Response(searchPage(
        result("201", "כוכב נעמה דמיונית יד שנייה במלאי 2"),
      )),
    );
  };

  const response = await lookupBooksefer(BOOK, fetcher);
  assertEquals(response.status, "ok");
  assertEquals(response.places.length, 1);
  assertEquals(
    response.places[0].website,
    "https://www.booksefer.co.il/index.php?dir=site&page=catalog&op=item&cs=201",
  );
  assertEquals(
    requestedUrl,
    "https://www.booksefer.co.il/index.php?dir=site&page=search&q=%D7%9B%D7%95%D7%9B%D7%91",
  );
  assertEquals(requestedUa, STOCK_USER_AGENT);
});

for (
  const [label, stock] of [
    ["sold", "נמכר"],
    ["temporarily unavailable", "אזל זמנית"],
    ["missing", "חסר"],
    ["no stock word", "יד שנייה"],
  ] as const
) {
  Deno.test(`lookupBooksefer excludes ${label}`, async () => {
    const fetcher: typeof fetch = () =>
      Promise.resolve(
        new Response(
          searchPage(result("301", `כוכב נעמה דמיונית ${stock}`)),
        ),
      );
    assertEquals(await lookupBooksefer(BOOK, fetcher), {
      status: "ok",
      places: [],
    });
  });
}

Deno.test("lookupBooksefer enforces author and uses title starts-with", async () => {
  const wrongAuthor: typeof fetch = () =>
    Promise.resolve(
      new Response(
        searchPage(result("401", "כוכב סופרת אחרת במלאי 1")),
      ),
    );
  assertEquals((await lookupBooksefer(BOOK, wrongAuthor)).places, []);

  const longerTitle: typeof fetch = () =>
    Promise.resolve(
      new Response(
        searchPage(result("402", "כוכב מעבר לאופק נעמה דמיונית במלאי 1")),
      ),
    );
  assertEquals((await lookupBooksefer(BOOK, longerTitle)).places.length, 1);
});

Deno.test("lookupBooksefer returns unknown for HTTP, fetch, and page failures", async () => {
  const serverError =
    (() =>
      Promise.resolve(new Response("error", { status: 500 }))) as typeof fetch;
  assertEquals(await lookupBooksefer(BOOK, serverError), {
    status: "unknown",
    places: [],
  });

  const throws = (() => Promise.reject(new Error("offline"))) as typeof fetch;
  assertEquals(await lookupBooksefer(BOOK, throws), {
    status: "unknown",
    places: [],
  });

  const unrecognised =
    (() =>
      Promise.resolve(new Response("<main>other page</main>"))) as typeof fetch;
  assertEquals(await lookupBooksefer(BOOK, unrecognised), {
    status: "unknown",
    places: [],
  });

  const hangs = (() => new Promise<Response>(() => {})) as typeof fetch;
  assertEquals(await lookupBooksefer(BOOK, hangs, { timeoutMs: 5 }), {
    status: "unknown",
    places: [],
  });
});

Deno.test("lookupBooksefer strips trailing edition labels in parentheses or brackets", async () => {
  for (
    const title of [
      "מגדלור חצות (מהדורת 1999)",
      "מגדלור חצות [כריכה רכה]",
    ]
  ) {
    let requestedUrl = "";
    const fetcher: typeof fetch = (url) => {
      requestedUrl = String(url);
      return Promise.resolve(
        new Response(searchPage(
          result("501", "מגדלור חצות נעמה דמיונית יד שנייה במלאי 1"),
        )),
      );
    };

    const response = await lookupBooksefer(
      { title, author: "נעמה דמיונית" },
      fetcher,
    );
    const q = new URL(requestedUrl).searchParams.get("q") ?? "";
    assertEquals(q.includes("מגדלור חצות"), true);
    assertEquals(q.includes("מהדורת"), false);
    assertEquals(q.includes("כריכה"), false);
    assertEquals(response.status, "ok");
    assertEquals(response.places.length, 1);
  }
});

Deno.test("lookupBooksefer keeps plain titles without edition labels", async () => {
  let requestedUrl = "";
  const fetcher: typeof fetch = (url) => {
    requestedUrl = String(url);
    return Promise.resolve(
      new Response(searchPage(
        result("502", "מגדלור חצות נעמה דמיונית במלאי 1"),
      )),
    );
  };

  const response = await lookupBooksefer(
    { title: "מגדלור חצות", author: "נעמה דמיונית" },
    fetcher,
  );
  assertEquals(
    new URL(requestedUrl).searchParams.get("q"),
    "מגדלור חצות",
  );
  assertEquals(response.status, "ok");
  assertEquals(response.places.length, 1);
});
