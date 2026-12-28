import { STOCK_USER_AGENT } from "./evrit.ts";
import type { StockPlace } from "./types.ts";

export type Seller = Record<string, unknown> & {
  userId: number;
  inStock: boolean;
  activityLevel: string;
};

export const SIMANIA_STORES: Array<{
  sellerId: number;
  place: StockPlace;
}> = [
  {
    sellerId: 148489,
    place: {
      id: "neta",
      code: "NETA",
      name: "נטע ספרים – יד שנייה",
      type: "store",
      address: "בית אל 5, חיפה",
      phone: "054-3179382",
      website: null,
      lat: 32.81539,
      lng: 34.97655,
    },
  },
  {
    sellerId: 24057,
    place: {
      id: "martef",
      code: "MARTEF",
      name: "מרתף הספר",
      type: "store",
      address: "סירקין 3, חיפה",
      phone: "04-8625719",
      website: null,
      lat: 32.81132,
      lng: 34.99992,
    },
  },
  {
    sellerId: 41412,
    place: {
      id: "moby-dick",
      code: "MOBYDICK",
      name: "מובי דיק – ספרים יד שנייה",
      type: "store",
      address: "מסדה 9א, חיפה",
      phone: "04-8705533",
      website: null,
      lat: 32.80877,
      lng: 34.99432,
    },
  },
  {
    sellerId: 208586,
    place: {
      id: "mishar-hasefer",
      code: "MISHAR",
      name: "מסחר הספר יוסף יצחק",
      type: "store",
      address: "החלוץ 31, חיפה",
      phone: "04-8628540",
      website: null,
      lat: 32.80956,
      lng: 34.99954,
    },
  },
  {
    sellerId: 293332,
    place: {
      id: "karon",
      code: "KARON",
      name: "קרון הספרים",
      type: "store",
      address: "הכלניות 2, קרית טבעון",
      phone: "04-9533461",
      website: null,
      lat: 32.72194,
      lng: 35.12986,
    },
  },
];

type Fetcher = typeof fetch;

export function simaniaBookUrl(id: number): string {
  return `https://simania.co.il/bookdetails.php?item_id=${id}`;
}

function initialSellersArray(value: string): unknown[] | null {
  const marker = '"initialSellers":';
  const markerAt = value.indexOf(marker);
  if (markerAt < 0) return null;

  let start = markerAt + marker.length;
  while (/\s/.test(value[start] ?? "")) start++;
  if (value[start] !== "[") return null;

  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = start; index < value.length; index++) {
    const char = value[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') inString = true;
    else if (char === "[") depth++;
    else if (char === "]") {
      depth--;
      if (depth === 0) {
        try {
          const parsed = JSON.parse(value.slice(start, index + 1));
          return Array.isArray(parsed) ? parsed : null;
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

export function parseSellers(html: string): Seller[] | null {
  const chunks: string[] = [];
  const push =
    /self\.__next_f\.push\(\s*\[\s*1\s*,\s*("(?:\\.|[^"\\])*")\s*\]\s*\)/g;
  for (const match of html.matchAll(push)) {
    try {
      const decoded = JSON.parse(match[1]);
      if (typeof decoded === "string") chunks.push(decoded);
    } catch {
      // A malformed unrelated chunk does not prevent recognizing later data.
    }
  }

  const rows = initialSellersArray(chunks.join(""));
  if (rows === null) return null;
  return rows.filter((row): row is Seller => {
    if (!row || typeof row !== "object") return false;
    const seller = row as Record<string, unknown>;
    return typeof seller.userId === "number" &&
      Number.isFinite(seller.userId) &&
      typeof seller.inStock === "boolean" &&
      typeof seller.activityLevel === "string";
  });
}

export async function lookupSimaniaStores(
  simaniaId: number,
  fetcher: Fetcher,
  { timeoutMs = 12000 }: { timeoutMs?: number } = {},
): Promise<{ status: "ok" | "unknown"; places: StockPlace[] }> {
  const url = simaniaBookUrl(simaniaId);
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new DOMException("Lookup timed out", "AbortError"));
    }, Math.max(0, timeoutMs));
  });
  try {
    const response = await Promise.race([
      fetcher(url, {
        method: "GET",
        headers: { "User-Agent": STOCK_USER_AGENT },
        signal: controller.signal,
      }),
      timeout,
    ]);
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw new Error(`Simania seller lookup failed: ${response.status}`);
    }
    const sellers = parseSellers(
      await Promise.race([response.text(), timeout]),
    );
    if (sellers === null) throw new Error("Unrecognised Simania book page");

    const available = new Set(
      sellers
        .filter((seller) =>
          seller.inStock === true && seller.activityLevel === "active"
        )
        .map((seller) => seller.userId),
    );
    return {
      status: "ok",
      places: SIMANIA_STORES
        .filter(({ sellerId }) => available.has(sellerId))
        .map(({ place }) => ({ ...place, website: url })),
    };
  } finally {
    clearTimeout(timer);
  }
}
