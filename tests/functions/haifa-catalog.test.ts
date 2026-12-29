import { assert, assertEquals } from "jsr:@std/assert@1";
import { normTitle } from "../../supabase/functions/_shared/stock.ts";
import {
  availableCopies,
  BRANCHES,
  branchKey,
  coreTitle,
  lookupCatalog,
  matchesCatalogItem,
  parseItemBranches,
  parseSearchResults,
  volumes,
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

const AUTHOR = "בדיוני, פלוני";
const UNKNOWN = { status: "unknown" as const, places: [] };
const matching = (from: number, count: number) =>
  Array.from(
    { length: count },
    (_, i) => row(String(from + i), "הגמד הסגול", AUTHOR),
  );

function run(fake: ReturnType<typeof stub>, book = BOOK) {
  return lookupCatalog("haifa-libraries", book, fake.fetcher, {
    sleep: fake.sleep,
  });
}

const itemCalls = (fake: ReturnType<typeof stub>) =>
  fake.calls.filter((call) => call.url.includes("itmInfSqr")).length;

Deno.test("lookupCatalog is unknown above 25 matching records", async () => {
  const fake = stub(searchPage(...matching(1, 30)));
  assertEquals(await run(fake), UNKNOWN);
});

Deno.test("lookupCatalog unions the branches of every matching record", async () => {
  const codes = ["PEV", "RMM", "ILN", "SRK", "KEL", "KSM"];
  const fake = stub(
    searchPage(...matching(1, 6)),
    (num) => itemPage(block(heading(codes[Number(num) - 1]), { notLoaned: 1 })),
  );
  const result = await run(fake);
  assertEquals(itemCalls(fake), 6);
  assertEquals(
    result.places.map((place) => place.id).sort(),
    codes.map((code) => `haifa-${code}`).sort(),
  );
});

Deno.test("lookupCatalog stops once every branch is in stock", async () => {
  const fake = stub(
    searchPage(...matching(1, 4)),
    () =>
      itemPage(
        ...BRANCHES["haifa-libraries"].map((branch) =>
          block(heading(branch.code!), { notLoaned: 1 })
        ),
      ),
  );
  const result = await run(fake);
  assertEquals(result.places.length, BRANCHES["haifa-libraries"].length);
  assertEquals(itemCalls(fake), 1);
});

Deno.test("coreTitle strips edition, volume and subtitle labels", () => {
  const title = "הגמד הסגול";
  for (
    const label of [
      " (2002)",
      " - 2 כרכים [מהדורת 2012]",
      " - ספר שני [כרכים ג'-ד']",
      " - מסע אל ההר",
      " (א-ב)",
      " - כרך ג - ד [מהדורה חדשה]",
      "",
    ]
  ) assertEquals(coreTitle(title + label), title);
  assertEquals(normTitle(coreTitle(`${title} : מסע אל ההר`)), title);
  assert(coreTitle(" - מסע") !== "");
});

Deno.test("lookupCatalog searches for the core title", async () => {
  const fake = stub(searchPage());
  await run(fake, { ...BOOK, title: "הגמד הסגול (1999)" });
  const form = fake.calls[1].init.body as FormData;
  assertEquals(form.get("FreeText_1"), "הגמד הסגול");
});

Deno.test("matchesCatalogItem accepts records with subtitles", () => {
  for (const label of [" - מסע אל ההר", " (א-ב)", " : מסע אל ההר"]) {
    assert(
      matchesCatalogItem(
        { title: `הגמד הסגול${label}`, author: AUTHOR },
        BOOK,
      ),
    );
  }
});

Deno.test("matchesCatalogItem keeps different volumes apart", () => {
  const matches = (book: string, record: string) =>
    matchesCatalogItem({ title: record, author: AUTHOR }, {
      ...BOOK,
      title: book,
    });
  const second = "הגמד הסגול - ספר שני [כרכים ג'-ד']";
  assert(matches(second, "הגמד הסגול (ג-ד)"));
  assert(matches(second, "הגמד הסגול"));
  assert(!matches(second, "הגמד הסגול (א-ב)"));
  assert(matches("הגמד הסגול - 2 כרכים", "הגמד הסגול (א-ב)"));
  assert(matches("הגמד הסגול - 2 כרכים", "הגמד הסגול (ג-ד)"));
  assertEquals(
    volumes("הגמד הסגול - כרך ג - ד [מהדורה חדשה]"),
    new Set([3, 4]),
  );
  assertEquals(volumes("הגמד הסגול - 2 כרכים"), new Set());
});

Deno.test("matchesCatalogItem tolerates surname spelling variants", () => {
  const matches = (author: string, record: string) =>
    matchesCatalogItem({ title: "הגמד הסגול", author: `${record}, בדוי` }, {
      ...BOOK,
      author,
    });
  assert(matches("בדוי טאראנגול", "טרנגול"));
  assert(matches("בדוי גרפנזק", "כרפנזק"));
  assert(matches("בדוי זלמנטוב (קרפדון)", "קרפדון"));
  assert(!matches("בדוי זלמנטוב", "קרפדון"));
  assert(!matches("בדוי גמל", "כמל"));
});

/** Answers POSTs after the first search with `next`. */
function paged(first: string, next: () => Response, item = () => itemPage()) {
  const fake = stub(first, item);
  let searches = 0;
  const fetcher = ((input: string | URL | Request, init: RequestInit = {}) => {
    const later = init.method === "POST" && searches++ > 0;
    const answer = fake.fetcher(input, init);
    return later ? Promise.resolve(next()) : answer;
  }) as typeof fetch;
  return { ...fake, fetcher };
}

const others = (from: number, count: number) =>
  Array.from(
    { length: count },
    (_, i) => row(String(from + i), "ספר שונה", AUTHOR),
  );

Deno.test("lookupCatalog reads Haifa's remaining result pages", async () => {
  const first = searchPage(...others(1, 25)) +
    `<div>נמצאו 30</div><input type="hidden" name="srchResCtlgOrderBy" value="DataCardField_1">
     <script>x({search_num:123})</script>`;
  const fake = paged(
    first,
    () =>
      new Response(
        `<table>${[...others(26, 4), ...matching(30, 1)].join("")}</table>`,
      ),
    () => itemPage(block(heading("RMM"), { notLoaned: 1 })),
  );
  const result = await run(fake);
  assertEquals(result.places.map((place) => place.id), ["haifa-RMM"]);
  const call = fake.calls[2];
  assertEquals(
    call.url,
    "https://haifa.libraries.co.il/BuildaGate8library/general/srchResCtlg_jqry.php",
  );
  assertEquals(call.init.method, "POST");
  assertEquals([...(call.init.body as URLSearchParams).entries()], [
    ["gpByPageNum", "0"],
    ["ThisCard", "Card1"],
    ["numOfResultsInPage", "200"],
    ["srchResCtlgOrderBy", "DataCardField_1"],
    ["srchResCtlgOrderByAD", "Asc"],
    ["search_num", "123"],
  ]);
  assert(fake.calls[3].url.includes("itmNum=30&"));

  for (
    const next of [
      () => new Response("no", { status: 500 }),
      () => new Response(`<table>${others(26, 2).join("")}</table>`),
    ]
  ) assertEquals(await run(paged(first, next)), UNKNOWN);
});

Deno.test("lookupCatalog reads Tirat's next result page", async () => {
  const branch = BRANCHES["tirat-library"][0];
  const rows = Array.from(
    { length: 10 },
    (_, i) => tiratRow(String(i + 1), "ספר שונה", AUTHOR),
  );
  const pager = ["0~Card1~א", "10~Card1~א"].map((s) =>
    `<a href="javascript:MovPageString('${s}')">x</a>`
  ).join("");
  const fake = paged(
    `<div>נמצאו 14</div><table>${rows.join("")}</table>${pager}`,
    () =>
      new Response(
        `<table>${
          [11, 12, 13].map((n) => tiratRow(String(n), "ספר שונה", AUTHOR))
            .join("")
        }${tiratRow("14", "הגמד הסגול", AUTHOR)}</table>${pager}`,
      ),
    () => itemPage(block(`${branch.catalogName}:`, { notLoaned: 1 })),
  );
  const result = await lookupCatalog("tirat-library", BOOK, fake.fetcher, {
    sleep: fake.sleep,
  });
  assertEquals(result.places.map((place) => place.id), ["tirat-TCL"]);
  assertEquals(
    fake.calls[2].url,
    `https://tirat-carmel.libraries.co.il/BuildaGate8library/general2/company_search_tree.php?PageString=${
      encodeURIComponent("10~Card1~א")
    }`,
  );
  assertEquals([...(fake.calls[2].init.body as FormData).entries()], [
    ...(fake.calls[1].init.body as FormData).entries(),
  ]);
  assert(fake.calls[3].url.includes("itmNum=14&"));
  assertEquals(fake.calls.length, 4);
});

Deno.test("parseSearchResults keeps rows apart despite a stray quote", () => {
  // Two such attributes pair up across the row boundary between them.
  const broken = (item: string, author: string) =>
    row(item, "ספר שונה", author).replace(
      "<td>",
      `<td aria-label="ספרייה ע"ש פלוני">`,
    );
  const page = searchPage(
    broken("1", "אלמוני, אלמוג"),
    broken("2", "שלמוני, בדוי"),
    row("3", "הגמד הסגול", AUTHOR),
  );
  const rows = parseSearchResults(page);
  assertEquals(rows.map((entry) => entry.author), [
    "אלמוני, אלמוג",
    "שלמוני, בדוי",
    AUTHOR,
  ]);
  assert(matchesCatalogItem(rows[2], BOOK));
});

Deno.test("availableCopies skips copies that cannot be borrowed", () => {
  const free = (name: string, notLoaned = 1) =>
    availableCopies(
      parseItemBranches(
        itemPage(block("סניף א:", { notLoaned }, [[name, 1]])),
      )[0],
    );
  for (
    const name of ["אבד", "העותק יצא מהמלאי", "חדר קריאה", 'ח"ק מבוגרים']
  ) assertEquals(free(name), 0);
  assertEquals(free("תצוגה"), 1);
  const [mixed] = parseItemBranches(itemPage(
    block("סניף א:", { notLoaned: 2 }, [["השאלה", 1], ["אבד", 1]]),
  ));
  assertEquals(availableCopies(mixed), 1);
});

Deno.test("lookupCatalog reports available copies of unknown branches", async () => {
  const fake = stub(
    searchPage(...matching(1, 1)),
    () =>
      itemPage(
        block("סניף לא מוכר:", { notLoaned: 1 }),
        block("סניף ריק:", { notLoaned: 0 }),
      ),
  );
  assertEquals(await run(fake), {
    status: "ok",
    places: [],
    unmapped: ["סניף לא מוכר"],
  });
  const none = stub(searchPage(...matching(1, 1)));
  assert(!("unmapped" in await run(none)));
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
