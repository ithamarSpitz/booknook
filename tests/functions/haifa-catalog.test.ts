import { assert, assertEquals } from "jsr:@std/assert@1";
import {
  availableCopies,
  BRANCHES,
  branchKey,
  lookupCatalog,
  matchesCatalogItem,
  parseItemBranches,
  parseSearchResults,
} from "../../supabase/functions/_shared/haifa-catalog.ts";

const UA = "BookNook/1.0 (personal reading app; on-demand availability lookup)";
const BOOK = { title: "הגמד הסגול [כריכה]", author: "פלוני בדיוני" };

function row(item: string, title: string, author?: string): string {
  const authorCell = author === undefined ? "" : `<td>
      <a href="javascript:sherch_on('DataCardField_9~x','הוצאה','Card1','')">הוצאה</a>
      <a href="javascript:sherch_on('DataCardField_0~DataCardName','${author}','Card1','')">${author}</a>
    </td>`;
  return `<tr class="srcRes1"><td>
    <a href="javascript:date_card_popup('${item}','Card1');">${title}</a>
  </td>${authorCell}</tr>`;
}

function searchPage(...rows: string[]): string {
  return `<form><input name="FreeText_1"></form><table>${
    rows.join("")
  }</table>`;
}

/** Tirat's shape: unclassed rows, a nested author table, an encoded author. */
function tiratRow(item: string, title: string, author?: string): string {
  const open = `href="JAVASCRIPT:date_card_popup('${item}','Card1');"`;
  const encoded = encodeURIComponent(author ?? "").replaceAll("%20", "+")
    .replaceAll("'", "%5C%27");
  const authorTable = author === undefined ? "" : `<table><tr><td>
      <a href="javascript:sherch_on('DataCardField_0~DataCardField_2','${encoded}','Card1',3)"><span dir=rtl >${author}</span></a>
    </td><td><a href="JAVASCRIPT:date_card_popup('99${item}','Card32');"><img src="i.gif"></a></td></tr></table>`;
  return `<tr>
    <td><a tabindex="0" ${open}><img src="i.gif" alt="צפייה" border="0"></a></td>
    <td>${authorTable}</td>
    <td><a tabindex="0" ${open}><span style="color:navy" dir=rtl >${title}</span></a></td>
    <td><a ${open}><img onmouseover="javascript:show('<br> עותק זמין<br>',this);" src="b.gif"></a></td>
  </tr>`;
}

function block(
  heading: string,
  counts: { notLoaned: number; holds?: number },
  sections: Array<[string, number]> = [],
): string {
  return `<div><b>${heading}</b></div>
    ${sections.map(([name, n]) => `<div>מדור ${name}: ${n}</div>`).join("")}
    <div>מספר העותקים המושאלים: 1</div>
    <div>מספר העותקים שאינם מושאלים: ${counts.notLoaned}</div>
    <div>מספר הזמנות\u200f: ${counts.holds ?? 0}</div>`;
}

function itemPage(...blocks: string[]): string {
  return `<style>a { color: red }</style><h1>הגמד הסגול</h1>${blocks.join("")}`;
}

const haifa = (code: string) =>
  BRANCHES["haifa-libraries"].find((branch) => branch.code === code)!;
const heading = (code: string) =>
  `${haifa(code).catalogName.replaceAll('"', "&quot;")} :\u200f`;

type Call = { url: string; init: RequestInit };

/** Answers the session, search and item requests from synthetic pages. */
function stub(
  search: string,
  item: (num: string) => string = () => itemPage(),
  failAt?: number,
) {
  const calls: Call[] = [];
  const sleeps: number[] = [];
  const events: string[] = [];
  const fetcher = ((input: string | URL | Request, init: RequestInit = {}) => {
    const url = String(input);
    calls.push({ url, init });
    events.push("fetch");
    if (calls.length - 1 === failAt) {
      return Promise.resolve(new Response("no", { status: 500 }));
    }
    if (url.includes("itmInfSqr")) {
      return Promise.resolve(
        new Response(item(new URL(url).searchParams.get("itmNum")!)),
      );
    }
    if (init.method === "POST") return Promise.resolve(new Response(search));
    return Promise.resolve(
      new Response("", {
        headers: [
          ["set-cookie", "other=1; path=/"],
          ["set-cookie", "PHPSESSID=abc123; path=/; HttpOnly"],
        ],
      }),
    );
  }) as typeof fetch;
  const sleep = (ms: number) => {
    sleeps.push(ms);
    events.push("sleep");
    return Promise.resolve();
  };
  return { fetcher, sleep, calls, sleeps, events };
}

Deno.test("parseSearchResults reads rows, decodes entities and deduplicates", () => {
  const html = searchPage(
    row("101", "צב &amp; ארנב", "בדיוני, פלוני"),
    row("101", "כותר אחר", "אלמוני, אלמוג"),
    row("102", "<b>הגמד</b> &quot;הסגול&quot;"),
    row("103", "גשר הסוכר", "ג&#39;ונתון, בדוי"),
  );
  assertEquals(parseSearchResults(html), [
    { item: "101", title: "צב & ארנב", author: "בדיוני, פלוני" },
    { item: "102", title: 'הגמד "הסגול"', author: "" },
    { item: "103", title: "גשר הסוכר", author: "ג'ונתון, בדוי" },
  ]);
});

Deno.test("parseSearchResults reads Tirat's unclassed rows and encoded authors", () => {
  const html = searchPage(
    tiratRow("111", "הגמד הסגול", "בדיוני, פלוני"),
    tiratRow("112", "צב &amp; ארנב"),
    tiratRow("113", "גשר הסוכר", "בדונץ', בדוי"),
  );
  assertEquals(parseSearchResults(html), [
    { item: "111", title: "הגמד הסגול", author: "בדיוני, פלוני" },
    { item: "112", title: "צב & ארנב", author: "" },
    { item: "113", title: "גשר הסוכר", author: "בדונץ', בדוי" },
  ]);
  assert(html.includes("%5C%27"));
  assert(matchesCatalogItem(parseSearchResults(html)[2], {
    title: "גשר הסוכר",
    author: "בדוי בדונץ'",
  }));
});

Deno.test("parseSearchResults keeps missing authors inside their own rows", () => {
  for (const makeRow of [row, tiratRow]) {
    const html = searchPage(
      makeRow("131", "כותר בדיקה א"),
      makeRow("132", "כותר בדיקה ב", "בדונץ, בדוי"),
      makeRow("133", "כותר בדיקה ג"),
    ) +
      `<a href="javascript:sherch_on('DataCardField_0~x','מחוץ, בדוי','Card1',3)">מחוץ</a>`;
    for (const page of [html, html.replaceAll("</tr>", "")]) {
      assertEquals(parseSearchResults(page).map((entry) => entry.author), [
        "",
        "בדונץ, בדוי",
        "",
      ]);
    }
  }
});

Deno.test("parseSearchResults does not throw on a malformed encoded author", () => {
  const [first] = parseSearchResults(
    searchPage(row("121", "הגמד הסגול", "%D7+%D7%90")),
  );
  assertEquals(first.author, "%D7 א");
});

Deno.test("parseItemBranches counts only free shelf copies", () => {
  const blocks = parseItemBranches(itemPage(
    block("סניף א :\u200f", { notLoaned: 1 }, [["מחסן", 1]]),
    block("סניף ב:", { notLoaned: 2, holds: 2 }, [["מבוגרים", 2]]),
    `<div>סניף חסר:</div><div>מספר העותקים המושאלים: 0</div>
     <div>מספר העותקים שאינם מושאלים: 3</div>`,
    block("סניף ג:", { notLoaned: 3, holds: 1 }, [["מבוגרים", 3]]),
  ));
  assertEquals(blocks.map((b) => branchKey(b.heading)), [
    "סניף א",
    "סניף ב",
    "סניף ג",
  ]);
  assertEquals(blocks.map(availableCopies), [0, 0, 2]);
  assertEquals(blocks[2].sections, [{ name: "מבוגרים", copies: 3 }]);
  assertEquals(blocks[2].loaned, 1);
});

Deno.test("matchesCatalogItem compares title and surname", () => {
  const item = { title: "הגמד הסגול", author: "בדיוני, פלוני" };
  assert(matchesCatalogItem(item, BOOK));
  assert(
    matchesCatalogItem(
      { title: "הגמד הסגול", author: "ווינטרמן, בדוי" },
      { title: "הגמד הסגול", author: "בדוי וינטרמן" },
    ),
  );
  assert(!matchesCatalogItem(item, { ...BOOK, author: "פלוני אחרוני" }));
  assert(!matchesCatalogItem(item, { ...BOOK, title: "הגמד הירוק" }));
  assert(matchesCatalogItem(item, { ...BOOK, author: null }));
  assert(!matchesCatalogItem(item, { ...BOOK, author: "א" }));
});

Deno.test("lookupCatalog calls the catalog in order with the exact fields", async () => {
  const fake = stub(
    searchPage(
      row("201", "הגמד הסגול", "בדיוני, פלוני"),
      row("202", "ספר שונה", "בדיוני, פלוני"),
    ),
    () =>
      itemPage(
        block(heading("RMM"), { notLoaned: 1 }),
        block("סניף לא מוכר:", { notLoaned: 5 }),
        block(heading("PEV"), { notLoaned: 2 }),
        block(heading("ILN"), { notLoaned: 1 }, [["עיון", 1]]),
      ),
  );
  const result = await lookupCatalog(
    "haifa-libraries",
    { ...BOOK, title: 'הגמד, "הסגול" [כריכה]' },
    fake.fetcher,
    { sleep: fake.sleep, pauseMs: 7 },
  );

  assertEquals(result.status, "ok");
  assertEquals(result.places.map((place) => place.id), [
    "haifa-PEV",
    "haifa-RMM",
  ]);
  assert(!("catalogName" in result.places[0]));
  const base = "https://haifa.libraries.co.il/BuildaGate8library/";
  assertEquals(fake.calls.map((call) => [call.init.method, call.url]), [
    ["GET", `${base}general2/company_search_tree.php?mc=101155`],
    ["POST", `${base}general2/company_search_tree.php`],
    [
      "GET",
      `${base}general/itmInfSqr.php?itmNum=201&itmType=Card1&libCat=-1&clsIcn=on&borderAddedToStyle=`,
    ],
  ]);
  for (const [index, call] of fake.calls.entries()) {
    const headers = new Headers(call.init.headers);
    assertEquals(headers.get("user-agent"), UA);
    assertEquals(
      headers.get("cookie"),
      index === 0 ? null : "PHPSESSID=abc123",
    );
  }
  assertEquals([...(fake.calls[1].init.body as FormData).entries()], [
    ["NewNameMade", "30213"],
    ["Referral", "button"],
    ["SiteName", "LIB_haifa"],
    ["SearchType", "Card1"],
    ["ThisCard", "Card1"],
    ["frtFlag", "c"],
    ["searchNum", "2"],
    ["ourChoiceSel_Card1", "-1"],
    ["SearchFildType_1", "DataCardName~DataCardField_1"],
    ["FreeText_1", "הגמד הסגול"],
    ["Bool_1", " and "],
    ["srcResWRflag", "r"],
  ]);
  assertEquals(fake.events, ["fetch", "sleep", "fetch", "sleep", "fetch"]);
  assertEquals(fake.sleeps, [7, 7]);
});

Deno.test("lookupCatalog uses the Tirat host and fields", async () => {
  const branch = BRANCHES["tirat-library"][0];
  const fake = stub(
    `<table>${
      [
        tiratRow("300", "ספר שונה", "בדיוני, פלוני"),
        tiratRow("301", "הגמד הסגול", "בדיוני, פלוני"),
      ].join("")
    }</table>`,
    () => itemPage(block(`${branch.catalogName}:`, { notLoaned: 1 })),
  );
  const result = await lookupCatalog("tirat-library", BOOK, fake.fetcher, {
    sleep: fake.sleep,
  });
  assertEquals(result.places.map((place) => place.id), ["tirat-TCL"]);
  assertEquals(
    fake.calls[0].url,
    "https://tirat-carmel.libraries.co.il/BuildaGate8library/general2/company_search_tree.php?mc=30213~Card1~~",
  );
  assertEquals(fake.calls.length, 3);
  assert(fake.calls[2].url.includes("itmNum=301&"));
  const form = fake.calls[1].init.body as FormData;
  assertEquals(form.get("SiteName"), "LIB_tirat-carmel");
  assertEquals(form.get("NewNameMade"), "30213");
});

Deno.test("lookupCatalog answers ok with no places when no row matches", async () => {
  for (const page of [searchPage(), searchPage(row("401", "ספר שונה"))]) {
    const fake = stub(page);
    assertEquals(
      await lookupCatalog("haifa-libraries", BOOK, fake.fetcher, {
        sleep: fake.sleep,
      }),
      { status: "ok", places: [] },
    );
    assertEquals(fake.calls.length, 2);
  }
});

Deno.test("lookupCatalog requests at most 3 items", async () => {
  const fake = stub(searchPage(
    ...["1", "2", "3", "4", "5"].map((n) =>
      row(n, "הגמד הסגול", "בדיוני, פלוני")
    ),
  ));
  await lookupCatalog("haifa-libraries", BOOK, fake.fetcher, {
    sleep: fake.sleep,
  });
  assertEquals(fake.calls.length, 5);
});

Deno.test("lookupCatalog is unknown on a failed step or an unrecognised page", async () => {
  const good = searchPage(row("501", "הגמד הסגול", "בדיוני, פלוני"));
  const unknown = { status: "unknown" as const, places: [] };
  for (const failAt of [0, 1, 2]) {
    const fake = stub(good, undefined, failAt);
    assertEquals(
      await lookupCatalog("haifa-libraries", BOOK, fake.fetcher, {
        sleep: fake.sleep,
      }),
      unknown,
    );
    assertEquals(fake.calls.length, failAt + 1);
  }
  const unreadable = stub(
    searchPage(`<a onclick="date_card_popup('502','Card1')">הגמד הסגול</a>`),
  );
  assertEquals(
    await lookupCatalog("tirat-library", BOOK, unreadable.fetcher, {
      sleep: unreadable.sleep,
    }),
    unknown,
  );
  const fake = stub("<html>blocked</html>");
  assertEquals(
    await lookupCatalog("haifa-libraries", BOOK, fake.fetcher, {
      sleep: fake.sleep,
    }),
    unknown,
  );
  const thrower = (() => Promise.reject(new Error("down"))) as typeof fetch;
  assertEquals(
    await lookupCatalog("haifa-libraries", BOOK, thrower),
    unknown,
  );
});

Deno.test("lookupCatalog is unknown when the whole budget runs out", async () => {
  let calls = 0;
  const hanging = (() => {
    calls++;
    return new Promise<Response>(() => {});
  }) as typeof fetch;
  assertEquals(
    await lookupCatalog("haifa-libraries", BOOK, hanging, { timeoutMs: 5 }),
    { status: "unknown", places: [] },
  );
  assertEquals(calls, 1);
});

Deno.test("every branch has a unique id, a local position and a catalog name", () => {
  const all = Object.values(BRANCHES).flat();
  assertEquals(new Set(all.map((branch) => branch.id)).size, all.length);
  for (const branch of all) {
    assert(Number.isFinite(branch.lat) && Number.isFinite(branch.lng));
    assert(branch.lat >= 32.7 && branch.lat <= 32.9);
    assert(branch.lng >= 34.9 && branch.lng <= 35.1);
    assert(branch.catalogName);
  }
});
