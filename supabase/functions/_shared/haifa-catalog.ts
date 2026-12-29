import { matchTitle } from "./catalog.ts";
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

// A `<tr` whose class contains srcRes. It may pass over markup and stray quotes
// in earlier attributes, but never into a cell or another row.
const CLASSIFIED_ROW =
  /<tr\b(?:(?!<\/?(?:tr|td|th|table)\b)[\s\S])*?\bclass\s*=\s*(?:"[^"<>]*srcRes|'[^'<>]*srcRes|srcRes)/gi;

/** Where the table holding the row at `start` ends, past any nested tables. */
function resultsEnd(html: string, start: number): number {
  const tables = /<table\b|<\/table\s*>/gi;
  tables.lastIndex = start;
  let depth = 0;
  for (let tag = tables.exec(html); tag; tag = tables.exec(html)) {
    if (tag[0][1] !== "/") depth++;
    else if (depth-- === 0) return tag.index;
  }
  return html.length;
}

/**
 * Classified rows are cut at the raw row starts, so a broken attribute cannot
 * merge two of them.
 */
function classifiedRows(html: string): string[] {
  const text = html.replace(/<!--[\s\S]*?-->/g, "");
  const starts = [...text.matchAll(CLASSIFIED_ROW)].map((match) => match.index);
  return starts.map((start, index) =>
    text.slice(start, starts[index + 1] ?? resultsEnd(text, start))
  );
}

/** Track complete row boundaries, including Tirat's nested author tables. */
function resultRows(html: string): string[] {
  const classified = classifiedRows(html);
  if (classified.length) return classified;
  type Row = { start: number; end: number; depth: number };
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
      const row = { depth: tableDepth, start: tag.index, end: html.length };
      rows.push(row);
      stack.push(row);
    } else if (/^<\/tr\s*>/i.test(tag[0])) {
      if (stack.at(-1)?.depth === tableDepth) {
        stack.pop()!.end = tag.index + tag[0].length;
      }
    }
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

// Stacks, reference, reserved, lost, withdrawn and reading-room shelves.
const NOT_BORROWABLE =
  /מחסן|עיון|שמור|(?<![א-ת])אבד(?![א-ת])|יצא מהמלאי|חדר קריאה|^(?:ח["״]ק|חק)(?:\s|$)/;

/** Copies on the open shelf that no other reader is waiting for. */
export function availableCopies(block: ItemBranch): number {
  const offShelf = block.sections
    .filter((section) => NOT_BORROWABLE.test(section.name))
    .reduce((sum, section) => sum + section.copies, 0);
  return Math.max(0, block.notLoaned - offShelf - block.holds);
}

type Book = { title: string; author: string | null };

const PART_LABEL = new RegExp(
  "\\s[-–]\\s+(?:כרך|כרכים|\\d+\\s+כרכים|ספר\\s+" +
    "(?:ראשון|שני|שלישי|רביעי|חמישי|שישי|ששי|שביעי|שמיני|תשיעי|עשירי|[א-ת]['׳]?))" +
    "(?![א-ת]).*$",
);
const LETTER_RANGE = /\s*\(\s*[א-י]['׳]?\s*[-–]\s*[א-י]['׳]?\s*\)$/;
const SUBTITLE = /^(.*\S)\s+[-–]\s+(?!.*\s[-–]\s).*$/;

/** The title without edition, volume and subtitle labels. */
export function coreTitle(title: string): string {
  let result = matchTitle(title);
  for (;;) {
    const next = matchTitle(
      result.replace(PART_LABEL, "").replace(LETTER_RANGE, ""),
    );
    if (next === result || !next) break;
    result = next;
  }
  result = matchTitle(result.replace(SUBTITLE, "$1"));
  return result || title.trim();
}

const VOLUME = "(\\d{1,3}|[א-י])['׳]?(?![א-ת\\d\"״])";
const VOLUME_PATTERNS = [
  new RegExp(
    `(?<![א-ת])(?:כרך|כרכים)\\s+${VOLUME}(?:\\s*[-–]\\s*${VOLUME})?`,
    "g",
  ),
  /\(\s*([א-י])['׳]?\s*[-–]\s*([א-י])['׳]?\s*\)/g,
];

function volumeNumber(text: string): number {
  return /\d/.test(text) ? Number(text) : "אבגדהוזחטי".indexOf(text) + 1;
}

/** The volume numbers a title names. A count of volumes names none. */
export function volumes(title: string): Set<number> {
  const found = new Set<number>();
  for (const pattern of VOLUME_PATTERNS) {
    for (const [, first, last = first] of title.matchAll(pattern)) {
      const ends = [volumeNumber(first), volumeNumber(last)];
      for (let n = Math.min(...ends); n <= Math.max(...ends); n++) found.add(n);
    }
  }
  return found;
}

/** Spellings vary in vowel letters and geresh, so words are compared without them. */
function skeleton(word: string): string {
  return word.replace(/[\u0591-\u05c7אהוי׳'"]/g, "");
}

/** At most one letter added, dropped or replaced. */
function oneEditApart(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) return false;
  let start = 0;
  while (start < a.length && a[start] === b[start]) start++;
  const skipA = a.length >= b.length ? 1 : 0;
  const skipB = b.length >= a.length ? 1 : 0;
  return a.slice(start + skipA) === b.slice(start + skipB);
}

function sameSurname(word: string, key: string): boolean {
  const a = skeleton(word);
  const b = skeleton(key);
  if (!a || !b) return word === key;
  return a === b || (a.length >= 4 && b.length >= 4 && oneEditApart(a, b));
}

/** The surname, and that of every alternative spelling given in parentheses. */
function surnameKeys(author: string): string[] {
  const alternatives = [...author.matchAll(/\(([^)]*)\)/g)].map((m) => m[1]);
  return [author, ...alternatives].map((name) => authorKey(name))
    .filter(Boolean);
}

function titleKey(title: string): string {
  return normTitle(bookTitleForSearch(coreTitle(title)));
}

export function matchesCatalogItem(
  row: { title: string; author: string },
  book: Book,
): boolean {
  const title = titleKey(book.title);
  if (!title || titleKey(row.title) !== title) return false;
  const wanted = volumes(book.title);
  const offered = volumes(row.title);
  if (wanted.size && offered.size && ![...wanted].some((n) => offered.has(n))) {
    return false;
  }
  if (!book.author?.trim()) return true;
  const keys = surnameKeys(book.author);
  return normTitle(row.author).split(" ").some((word) =>
    keys.some((key) => sameSurname(word, key))
  );
}

const USER_AGENT =
  "BookNook/1.0 (personal reading app; on-demand availability lookup)";
const SEARCH_PATH = "/BuildaGate8library/general2/company_search_tree.php";
const HAIFA_PAGE_PATH = "/BuildaGate8library/general/srchResCtlg_jqry.php";
const MAX_ITEMS = 25;
const MAX_ROWS = 200;

export type CatalogLookup = {
  status: "ok" | "unknown";
  places: StockPlace[];
  /** Headings with available copies that are not a known branch. */
  unmapped?: string[];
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
    FreeText_1: bookTitleForSearch(coreTitle(title))
      .replace(/[,;"']/g, "")
      .replace(/\s+/g, " ")
      .trim(),
    Bool_1: " and ",
    srcResWRflag: "r",
  };
  for (const [name, value] of Object.entries(fields)) form.append(name, value);
  return form;
}

/** The result count a search page announces, or 0 when it announces none. */
function resultTotal(html: string): number {
  const found = html.match(/נמצאו(?:\s|&nbsp;|<[^>]*>)*(\d+)/);
  return Number(found?.[1] ?? 0);
}

function inputValue(html: string, name: string): string | undefined {
  const tag = html.match(
    new RegExp(
      `<input\\b[^>]*\\bname\\s*=\\s*["']?${name}(?![\\w])[^>]*>`,
      "i",
    ),
  )?.[0];
  const value = tag?.match(/\bvalue\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
  return value ? value[1] ?? value[2] ?? value[3] : undefined;
}

function pageRows(html: string): SearchRow[] {
  const rows = parseSearchResults(html);
  // Items listed in a layout we cannot read are not the same as no items.
  if (!rows.length && /date_card_popup\('\d+',\s*'Card1'/i.test(html)) {
    throw new Error("catalog results not readable");
  }
  return rows;
}

/** Tirat's pager arguments by row offset; the first page is already read. */
function pagerArguments(html: string): Array<[number, string]> {
  return [...html.matchAll(/MovPageString\('([^']*)'\)/g)]
    .map(([, argument]) => decodeEntities(argument))
    .map((argument): [number, string] => [
      Number(argument.split("~", 1)[0]),
      argument,
    ])
    .filter(([offset]) => offset > 0);
}

export async function lookupCatalog(
  key: CatalogKey,
  book: Book,
  fetcher: typeof fetch,
  {
    timeoutMs = 15000,
    pauseMs = 250,
    sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  }: LookupOptions = {},
): Promise<CatalogLookup> {
  const catalog = CATALOGS[key];
  const origin = `https://${catalog.host}`;
  const controller = new AbortController();
  let cookie = "";
  let sent = 0;

  async function request(path: string, body?: FormData | URLSearchParams) {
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

  /** Every result row, following the catalog's paging when the first page is partial. */
  async function allRows(html: string, title: string): Promise<SearchRow[]> {
    const rows = new Map<string, SearchRow>();
    const add = (page: string) => {
      for (const row of pageRows(page)) {
        if (rows.size < MAX_ROWS && !rows.has(row.item)) {
          rows.set(row.item, row);
        }
      }
    };
    add(html);
    const total = resultTotal(html);
    if (rows.size >= total) return [...rows.values()];
    const wanted = Math.min(total, MAX_ROWS);

    if (key === "haifa-libraries") {
      const searchNum = html.match(/search_num\s*:\s*['"]?(\d+)/)?.[1];
      if (searchNum && rows.size < wanted) {
        const page = await request(
          HAIFA_PAGE_PATH,
          new URLSearchParams({
            gpByPageNum: "0",
            ThisCard: "Card1",
            numOfResultsInPage: String(MAX_ROWS),
            srchResCtlgOrderBy: inputValue(html, "srchResCtlgOrderBy") ??
              "DataCardName",
            srchResCtlgOrderByAD: inputValue(html, "srchResCtlgOrderByAD") ??
              "Asc",
            search_num: searchNum,
          }),
        );
        add(page.html);
      }
    } else {
      // Later pages may link further ones, so the queue grows as they are read.
      const queue = new Map(pagerArguments(html));
      const done = new Set<number>();
      while (rows.size < wanted) {
        const offset = [...queue.keys()].filter((n) => !done.has(n))
          .sort((a, b) => a - b)[0];
        if (offset === undefined) break;
        done.add(offset);
        const page = await request(
          `${SEARCH_PATH}?PageString=${encodeURIComponent(queue.get(offset)!)}`,
          searchForm(catalog, title),
        );
        add(page.html);
        for (const [next, argument] of pagerArguments(page.html)) {
          if (!queue.has(next)) queue.set(next, argument);
        }
      }
    }
    if (rows.size < wanted) throw new Error("catalog results incomplete");
    return [...rows.values()];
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

    const items = (await allRows(html, book.title))
      .filter((row) => matchesCatalogItem(row, book));
    if (items.length > MAX_ITEMS) {
      throw new Error("catalog has too many matching records");
    }
    const known = BRANCHES[key].map((branch) => branchKey(branch.catalogName));
    const inStock = new Set<string>();
    for (const { item } of items) {
      if (known.every((name) => inStock.has(name))) break;
      const page = await request(
        `/BuildaGate8library/general/itmInfSqr.php?itmNum=${item}&itmType=Card1&libCat=-1&clsIcn=on&borderAddedToStyle=`,
      );
      for (const block of parseItemBranches(page.html)) {
        if (availableCopies(block) > 0) inStock.add(branchKey(block.heading));
      }
    }
    const unmapped = [...inStock].filter((name) => !known.includes(name))
      .sort();
    return {
      status: "ok",
      places: BRANCHES[key]
        .filter((branch) => inStock.has(branchKey(branch.catalogName)))
        .map(({ catalogName: _, ...place }) => place),
      ...(unmapped.length ? { unmapped } : {}),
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
