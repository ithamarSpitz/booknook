import { authorKey, bookTitleForSearch, normTitle } from "./stock.ts";
import type { StockPlace } from "./types.ts";

/**
 * Lookup in the public libraries.co.il ("BuildaGate") catalogs of the Haifa
 * municipal libraries and the Tirat Carmel library.
 */

export type CatalogKey = "haifa-libraries" | "tirat-library";

type Catalog = {
  host: string;
  sessionPath: string;
  newNameMade: string;
  siteName: string;
};

export const CATALOGS: Record<CatalogKey, Catalog> = {
  "haifa-libraries": {
    host: "haifa.libraries.co.il",
    sessionPath:
      "/BuildaGate8library/general2/company_search_tree.php?mc=101155",
    newNameMade: "30213",
    siteName: "LIB_haifa",
  },
  "tirat-library": {
    host: "tirat-carmel.libraries.co.il",
    sessionPath:
      "/BuildaGate8library/general2/company_search_tree.php?mc=30213~Card1~~",
    newNameMade: "30213",
    siteName: "LIB_tirat-carmel",
  },
};

export type CatalogBranch = StockPlace & { catalogName: string };

type BranchRow = [
  code: string,
  catalogName: string,
  name: string,
  address: string,
  phone: string | null,
  lat: number,
  lng: number,
];

function branches(
  key: CatalogKey,
  prefix: string,
  city: string,
  rows: BranchRow[],
): CatalogBranch[] {
  return rows.map(([code, catalogName, name, address, phone, lat, lng]) => ({
    id: `${prefix}-${code}`,
    code,
    catalogName,
    name,
    type: "library",
    address: `${address}${city}`,
    phone,
    website: `https://${CATALOGS[key].host}/`,
    lat,
    lng,
  }));
}

export const BRANCHES: Record<CatalogKey, CatalogBranch[]> = {
  "haifa-libraries": branches("haifa-libraries", "haifa", ", חיפה", [
    [
      "PEV",
      'ספרייה מרכזית ע"ש פבזנר',
      "ספריית פבזנר – הספרייה המרכזית",
      "פבזנר 53",
      "04-8667766",
      32.8086,
      34.9975,
    ],
    [
      "YLB",
      'ספריה ע"ש אלעד ריבן בבית יד לבנים',
      "ספריית יד לבנים ע״ש אלעד ריבן",
      "הירקון 48",
      "04-8348760",
      32.7898,
      34.9844,
    ],
    [
      "MHK",
      "ספריית מרכז הכרמל",
      "ספריית מרכז הכרמל (זמנית בבית יד לבנים)",
      "הירקון 48",
      "04-8381211",
      32.7898,
      34.9844,
    ],
    [
      "ILN",
      "ספריית אילנות",
      "ספריית אילנות",
      "הסנה 8",
      "04-8384712",
      32.8121,
      34.9695,
    ],
    [
      "BHN",
      "ספריית בית היינה",
      "ספריית בית היינה",
      "הקונגרס 43",
      "04-8403108",
      32.8345,
      35.0568,
    ],
    [
      "BNG",
      "ספריית בית נגלר",
      "ספריית בית נגלר",
      "שדרות בן צבי 14",
      "04-8490748",
      32.8134,
      35.0729,
    ],
    [
      "BGL",
      "ספריית בת גלים",
      "ספריית בת גלים",
      "העלייה 45",
      "04-8513074",
      32.8321,
      34.9777,
    ],
    [
      "NDV",
      "ספריית נווה דוד",
      "ספריית נווה דוד",
      "יהושפט 6",
      "04-8374871",
      32.8077,
      34.961,
    ],
    [
      "NYS",
      "ספריית נווה יוסף",
      "ספריית נווה יוסף",
      "הרב משאש 1",
      "04-8129209",
      32.7929,
      35.0205,
    ],
    [
      "NSH",
      'ספריית נווה שאנן ע"ש ש.שלום',
      "ספריית נווה שאנן ע״ש ש. שלום",
      "טרומפלדור 28",
      "04-8326255",
      32.7866,
      35.0199,
    ],
    [
      "SRK",
      "ספריית סורוקה",
      "ספריית סורוקה",
      "סורוקה 39",
      "04-8343447",
      32.7735,
      34.9923,
    ],
    [
      "KEL",
      "ספריית קרית אליעזר",
      "ספריית קריית אליעזר",
      "אבנר 10",
      "04-8514286",
      32.8296,
      34.979,
    ],
    [
      "KSM",
      "ספריית קרית שמואל",
      "ספריית קריית שמואל",
      "הנציב 17",
      "04-8737593",
      32.8319,
      35.0678,
    ],
    [
      "KSP",
      "ספריית קרית שפרינצק",
      "ספריית קריית שפרינצק",
      "דרך צרפת 38",
      "04-8314950",
      32.8202,
      34.9593,
    ],
    [
      "RMM",
      "ספריית רוממה",
      "ספריית רוממה",
      "אורן 27",
      "04-8343445",
      32.7847,
      34.9959,
    ],
  ]),
  "tirat-library": branches("tirat-library", "tirat", "", [
    [
      "TCL",
      "ספרייה טירת כרמל",
      "הספרייה העירונית טירת כרמל",
      "הפלמ״ח, טירת כרמל",
      null,
      32.7604,
      34.9749,
    ],
  ]),
};

const DIRECTION_MARKS = /[\u200e\u200f]/g;

export function branchKey(text: string): string {
  return text
    .replace(DIRECTION_MARKS, "")
    .trim()
    .replace(/:$/, "")
    .replace(/\s+/g, " ")
    .trim();
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  lrm: "\u200e",
  rlm: "\u200f",
  ndash: "–",
  mdash: "—",
};

function decodeEntities(text: string): string {
  return text.replace(
    /&(#x[0-9a-f]+|#\d+|[a-z]+);/gi,
    (whole, entity: string) => {
      if (entity[0] !== "#") {
        return NAMED_ENTITIES[entity.toLowerCase()] ?? whole;
      }
      const code = entity[1].toLowerCase() === "x"
        ? parseInt(entity.slice(2), 16)
        : Number(entity.slice(1));
      return code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    },
  );
}

function cleanText(html: string): string {
  return decodeEntities(html.replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ")
    .trim();
}

export type SearchRow = { item: string; title: string; author: string };

// Tirat writes the scheme of its title links as "JAVASCRIPT:".
const ITEM_LINK =
  /href="javascript:date_card_popup\('(\d+)',\s*'Card1'\);?"[^>]*>([\s\S]*?)<\/a>/gi;
// The author argument may hold an escaped quote, so it ends only before 'Card1'.
const AUTHOR_LINK =
  /javascript:sherch_on\('DataCardField_0[^']*',\s*'((?:\\.|[^'\\])*)',\s*'Card1'/;

/** Tirat URL-encodes the author argument; Haifa sends it as plain text. */
function authorText(argument: string): string {
  let text = argument;
  if (/%[0-9a-f]{2}/i.test(text)) {
    text = text.replaceAll("+", " ").replace(/(%[0-9a-f]{2})+/gi, (run) => {
      try {
        return decodeURIComponent(run);
      } catch {
        return run;
      }
    });
  }
  return decodeEntities(text).replace(/\\(.)/g, "$1").trim();
}

/** Track complete row boundaries, including Tirat's nested author tables. */
function resultRows(html: string): string[] {
  type Row = { start: number; end: number; classified: boolean; depth: number };
  const rows: Row[] = [];
  const stack: Row[] = [];
  let tableDepth = 0;
  // Quoted attributes can contain markup (for example a tooltip with <br>).
  const tags =
    /<!--[\s\S]*?-->|<\/?[a-z][a-z0-9]*(?:\s+(?:"[^"]*"|'[^']*'|[^'">])*)?\s*>/gi;
  for (const tag of html.matchAll(tags)) {
    if (/^<table\b/i.test(tag[0])) {
      tableDepth++;
    } else if (/^<\/table\s*>/i.test(tag[0])) {
      // HTML permits omitting </tr>; a table end still closes its rows.
      while (stack.length && stack.at(-1)!.depth >= tableDepth) {
        stack.pop()!.end = tag.index;
      }
      tableDepth = Math.max(0, tableDepth - 1);
    } else if (/^<tr\b/i.test(tag[0])) {
      if (stack.at(-1)?.depth === tableDepth) stack.pop()!.end = tag.index;
      const row = {
        depth: tableDepth,
        start: tag.index,
        end: html.length,
        classified: /\bclass\s*=\s*["']srcRes/i.test(tag[0]),
      };
      rows.push(row);
      stack.push(row);
    } else if (/^<\/tr\s*>/i.test(tag[0])) {
      if (stack.at(-1)?.depth === tableDepth) {
        stack.pop()!.end = tag.index + tag[0].length;
      }
    }
  }
  const classified = rows.filter((row) => row.classified);
  if (classified.length) {
    return classified.map((row, index) =>
      html.slice(
        row.start,
        Math.min(row.end, classified[index + 1]?.start ?? html.length),
      )
    );
  }
  // The nearest enclosing row of an item's first link is its own result row.
  // Keeping that entire row includes authors printed before the title link.
  const selected = new Set<Row>();
  for (const link of html.matchAll(ITEM_LINK)) {
    const row = rows.findLast((row) =>
      row.start < link.index && row.end > link.index
    );
    if (row) selected.add(row);
  }
  return [...selected].sort((a, b) => a.start - b.start)
    .map((row) => html.slice(row.start, row.end));
}

export function parseSearchResults(html: string): SearchRow[] {
  const rows = new Map<string, SearchRow>();
  for (const htmlRow of resultRows(html)) {
    const author = authorText(htmlRow.match(AUTHOR_LINK)?.[1] ?? "");
    for (const [, item, content] of htmlRow.matchAll(ITEM_LINK)) {
      // Icon and thumbnail links carry no title.
      if (rows.has(item) || /<img\b/i.test(content)) continue;
      const title = cleanText(content);
      if (title) rows.set(item, { item, title, author });
    }
  }
  return [...rows.values()];
}

export type ItemBranch = {
  heading: string;
  sections: Array<{ name: string; copies: number }>;
  loaned: number;
  notLoaned: number;
  holds: number;
};

const SECTION_LINE = /^מדור\s+(.+?)\s*:\s*(\d+)$/;
const COUNT_LINES = [
  ["loaned", /^מספר העותקים המושאלים\s*:\s*(\d+)$/],
  ["notLoaned", /^מספר העותקים שאינם מושאלים\s*:\s*(\d+)$/],
  ["holds", /^מספר הזמנות\s*:\s*(\d+)$/],
] as const;

function textLines(html: string): string[] {
  return html
    .replace(/<!--[\s\S]*?-->|<(script|style)\b[\s\S]*?<\/\1\s*>/gi, "<br>")
    .replace(/\s+/g, " ")
    .split(/<[^>]*>/)
    .map((node) => decodeEntities(node).replace(/\s+/g, " ").trim())
    .filter((line) => line.replace(DIRECTION_MARKS, "").trim() !== "");
}

export function parseItemBranches(html: string): ItemBranch[] {
  const blocks: ItemBranch[] = [];
  let open:
    | (Pick<ItemBranch, "heading" | "sections"> & Partial<ItemBranch>)
    | null = null;
  // The first line is the item title.
  for (const line of textLines(html).slice(1)) {
    const plain = line.replace(DIRECTION_MARKS, "").trim();
    if (plain.endsWith(":") && !/^(מדור|מספר)/.test(plain)) {
      open = { heading: line, sections: [] };
      continue;
    }
    if (!open) continue;
    const section = plain.match(SECTION_LINE);
    if (section) {
      open.sections.push({ name: section[1], copies: Number(section[2]) });
      continue;
    }
    for (const [field, pattern] of COUNT_LINES) {
      const count = plain.match(pattern);
      if (count) open[field] = Number(count[1]);
    }
    const { loaned, notLoaned, holds } = open;
    if (
      loaned !== undefined && notLoaned !== undefined && holds !== undefined
    ) {
      blocks.push({ ...open, loaned, notLoaned, holds });
      open = null;
    }
  }
  return blocks;
}

/** Copies on the open shelf that no other reader is waiting for. */
export function availableCopies(block: ItemBranch): number {
  const offShelf = block.sections
    .filter((section) => /מחסן|עיון|שמור/.test(section.name))
    .reduce((sum, section) => sum + section.copies, 0);
  return block.notLoaned - offShelf - block.holds;
}

type Book = { title: string; author: string | null };

/** Hebrew spelling varies in ו and י, so both sides are compared without them. */
function skeleton(word: string): string {
  return word.replace(/[וי]/g, "");
}

export function matchesCatalogItem(
  row: { title: string; author: string },
  book: Book,
): boolean {
  const title = normTitle(bookTitleForSearch(book.title));
  if (!title || normTitle(bookTitleForSearch(row.title)) !== title) {
    return false;
  }
  if (!book.author?.trim()) return true;
  const key = skeleton(authorKey(book.author));
  if (!key) return false;
  return normTitle(row.author).split(" ").some((word) =>
    skeleton(word) === key
  );
}

const USER_AGENT =
  "BookNook/1.0 (personal reading app; on-demand availability lookup)";
const SEARCH_PATH = "/BuildaGate8library/general2/company_search_tree.php";
const MAX_ITEMS = 3;

export type CatalogLookup = {
  status: "ok" | "unknown";
  places: StockPlace[];
};

export type LookupOptions = {
  timeoutMs?: number;
  pauseMs?: number;
  sleep?: (ms: number) => Promise<unknown>;
};

function searchForm(catalog: Catalog, title: string): FormData {
  const form = new FormData();
  const fields = {
    NewNameMade: catalog.newNameMade,
    Referral: "button",
    SiteName: catalog.siteName,
    SearchType: "Card1",
    ThisCard: "Card1",
    frtFlag: "c",
    searchNum: "2",
    ourChoiceSel_Card1: "-1",
    SearchFildType_1: "DataCardName~DataCardField_1",
    FreeText_1: bookTitleForSearch(title)
      .replace(/[,;"']/g, "")
      .replace(/\s+/g, " ")
      .trim(),
    Bool_1: " and ",
    srcResWRflag: "r",
  };
  for (const [name, value] of Object.entries(fields)) form.append(name, value);
  return form;
}

export async function lookupCatalog(
  key: CatalogKey,
  book: Book,
  fetcher: typeof fetch,
  {
    timeoutMs = 12000,
    pauseMs = 1000,
    sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  }: LookupOptions = {},
): Promise<CatalogLookup> {
  const catalog = CATALOGS[key];
  const origin = `https://${catalog.host}`;
  const controller = new AbortController();
  let cookie = "";
  let sent = 0;

  async function request(path: string, body?: FormData) {
    if (sent++ > 0) await sleep(pauseMs);
    // Nothing more is sent once the budget has run out.
    controller.signal.throwIfAborted();
    const headers: Record<string, string> = { "User-Agent": USER_AGENT };
    if (cookie) headers.cookie = cookie;
    const response = await fetcher(`${origin}${path}`, {
      method: body ? "POST" : "GET",
      headers,
      body,
      signal: controller.signal,
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`catalog status ${response.status}`);
    }
    return { headers: response.headers, html: await response.text() };
  }

  async function run(): Promise<CatalogLookup> {
    const session = await request(catalog.sessionPath);
    cookie = session.headers.getSetCookie()
      .map((value) => value.split(";", 1)[0].trim())
      .find((pair) => pair.startsWith("PHPSESSID=")) ?? "";
    if (!cookie) throw new Error("catalog session missing");

    const { html } = await request(
      SEARCH_PATH,
      searchForm(catalog, book.title),
    );
    if (
      !/<table\b|name\s*=\s*["'](FreeText_1|ThisCard|NewNameMade)["']/i.test(
        html,
      )
    ) throw new Error("catalog search page not recognised");

    const rows = parseSearchResults(html);
    // Items listed in a layout we cannot read are not the same as no items.
    if (!rows.length && /date_card_popup\('\d+',\s*'Card1'/i.test(html)) {
      throw new Error("catalog results not readable");
    }
    const items = rows
      .filter((row) => matchesCatalogItem(row, book))
      .slice(0, MAX_ITEMS);
    const inStock = new Set<string>();
    for (const { item } of items) {
      const page = await request(
        `/BuildaGate8library/general/itmInfSqr.php?itmNum=${item}&itmType=Card1&libCat=-1&clsIcn=on&borderAddedToStyle=`,
      );
      for (const block of parseItemBranches(page.html)) {
        if (availableCopies(block) > 0) inStock.add(branchKey(block.heading));
      }
    }
    return {
      status: "ok",
      places: BRANCHES[key]
        .filter((branch) => inStock.has(branchKey(branch.catalogName)))
        .map(({ catalogName: _, ...place }) => place),
    };
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  const budget = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new Error("catalog timeout"));
    }, timeoutMs);
  });
  try {
    return await Promise.race([run(), budget]);
  } catch {
    return { status: "unknown", places: [] };
  } finally {
    clearTimeout(timer);
  }
}
