import { surnameSpellings } from "../author-sound.ts";
import { ProviderError } from "../bridges.ts";
import { nameSoundScore } from "../names.ts";
import { fetchRetry } from "../utils.ts";

const NLI_SRU = "https://nli.alma.exlibrisgroup.com/view/sru/972NNL_INST";

export type ParsedNliAuthors = { records: number; headings: string[] };

function cleanLatinName(name: string): string {
  return String(name ?? "")
    .replace(/[^\p{L}\p{N} '\-]/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
}

export function nliAuthorQuery(englishName: string): string {
  const clean = cleanLatinName(englishName);
  return clean ? `alma.creator all "${clean}" AND alma.language==heb` : "";
}

function nliHebrewNameQuery(name: string): string {
  const clean = String(name ?? "")
    .replace(/["\\]/g, " ")
    .replace(/\s+/gu, " ")
    .trim();
  return clean ? `alma.creator all "${clean}" AND alma.language==heb` : "";
}

function decodeXml(value: string): string {
  return value.replace(
    /&(?:#(x[0-9a-f]+|\d+)|amp|lt|gt|quot|apos);/gi,
    (entity, numeric: string | undefined) => {
      if (numeric) {
        const point = numeric[0].toLowerCase() === "x"
          ? Number.parseInt(numeric.slice(1), 16)
          : Number.parseInt(numeric, 10);
        return Number.isFinite(point) ? String.fromCodePoint(point) : entity;
      }
      return ({
        "&amp;": "&",
        "&lt;": "<",
        "&gt;": ">",
        "&quot;": '"',
        "&apos;": "'",
      } as Record<string, string>)[
        entity.toLowerCase()
      ] ?? entity;
    },
  );
}

function xmlText(value: string): string {
  return decodeXml(value.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim());
}

function datafields(record: string, tag: string): string[] {
  const pattern = new RegExp(
    `<(?:[\\w.-]+:)?datafield\\b[^>]*\\btag=["']${tag}["'][^>]*>([\\s\\S]*?)<\\/(?:[\\w.-]+:)?datafield>`,
    "gi",
  );
  return [...record.matchAll(pattern)].map((match) => match[1]);
}

function subfields(field: string): Array<{ code: string; value: string }> {
  return [...field.matchAll(
    /<(?:[\w.-]+:)?subfield\b[^>]*\bcode=["']([^"']+)["'][^>]*>([\s\S]*?)<\/(?:[\w.-]+:)?subfield>/gi,
  )].map((match) => ({ code: match[1], value: xmlText(match[2]) }));
}

function marcRecords(xml: string): string[] {
  const recordData = [...xml.matchAll(
    /<(?:[\w.-]+:)?recordData\b[^>]*>([\s\S]*?)<\/(?:[\w.-]+:)?recordData>/gi,
  )].map((match) => match[1]);
  if (recordData.length) return recordData;
  return [...xml.matchAll(
    /<(?:[\w.-]+:)?record\b[^>]*>([\s\S]*?)<\/(?:[\w.-]+:)?record>/gi,
  )].map((match) => match[1]).filter((record) =>
    /<(?:[\w.-]+:)?datafield\b/i.test(record)
  );
}

function cleanHeadingPart(value: string): string {
  return value.replace(/[\s\p{P}]+$/gu, "").trim();
}

function headingName(value: string): string {
  const parts = value.split(",").map(cleanHeadingPart).filter(Boolean);
  if (parts.length < 2) return parts[0] ?? "";
  return `${parts[1]} ${parts[0]}`.trim();
}

export function parseNliAuthorRecords(xml: string): ParsedNliAuthors {
  if (/<(?:[\w.-]+:)?diagnostics\b/i.test(xml)) {
    throw new Error("NLI SRU response contains diagnostics");
  }
  const count = xml.match(
    /<(?:[\w.-]+:)?numberOfRecords\b[^>]*>\s*(\d+)\s*<\/(?:[\w.-]+:)?numberOfRecords>/i,
  );
  if (!count) throw new Error("NLI SRU response has no numberOfRecords");

  const headings: string[] = [];
  for (const record of marcRecords(xml)) {
    const isTranslation = datafields(record, "041").some((field) =>
      subfields(field).some(({ code, value }) =>
        code === "h" && value.trim() !== "" &&
        value.trim().toLowerCase() !== "heb"
      )
    );
    if (!isTranslation) continue;
    for (const field of datafields(record, "100")) {
      const values = subfields(field);
      if (
        !values.some(({ code, value }) =>
          code === "9" && value.trim().toLowerCase() === "heb"
        )
      ) continue;
      const author = values.find(({ code }) => code === "a")?.value ?? "";
      const heading = headingName(author);
      if (heading) headings.push(heading);
      break;
    }
  }
  return { records: Number(count[1]), headings };
}

function skeletonWord(word: string, foldHe = false): string {
  const folded = word
    .replace(/[\u0591-\u05c7]/g, "")
    .replace(
      /[ךםןףץ]/g,
      (letter) =>
        ({ ך: "כ", ם: "מ", ן: "נ", ף: "פ", ץ: "צ" })[letter] ?? letter,
    )
    .replace(/[יוא'"`׳״.]/g, "");
  return foldHe ? folded.replace(/ה/g, "") : folded;
}

function skeletonWordsWithHe(name: string, foldHe: boolean): string[] {
  return String(name ?? "").split(/[\s-]+/u).map((word) =>
    skeletonWord(word, foldHe)
  ).filter(Boolean);
}

export function skeletonWords(name: string): string[] {
  return skeletonWordsWithHe(name, false);
}

export function sameAuthorSkeleton(a: string, b: string): boolean {
  const left = skeletonWords(a);
  const right = skeletonWords(b);
  if (!left.length || !right.length) return false;
  const direct = left[left.length - 1] === right[right.length - 1] &&
    (left.length < 2 || right.length < 2 || left[0] === right[0]);
  if (direct) return true;
  return left.length === 2 && right.length === 2 &&
    left[0] === right[1] && left[1] === right[0];
}

function oneStepVariants(word: string): string[] {
  const variants = [
    word.replace(/יי/g, "י"),
    word.replace(/וו/g, "ו"),
    word.replace(/אי/g, "יא"),
    word.replace(/יא/g, "אי"),
  ];
  return variants.filter((variant) => variant !== word);
}

export function spellingVariants(name: string, max = 8): string[] {
  if (max <= 0) return [];
  const words = String(name ?? "").split(/(\s+)/u);
  const out = [name];
  const seen = new Set(out);
  for (let index = 0; index < words.length && out.length < max; index += 2) {
    const original = words[index];
    if (!original) continue;
    let frontier = [original];
    const wordSeen = new Set(frontier);
    for (let pass = 0; pass < 2 && out.length < max; pass++) {
      const next: string[] = [];
      for (const word of frontier) {
        for (const variant of oneStepVariants(word)) {
          if (wordSeen.has(variant)) continue;
          wordSeen.add(variant);
          next.push(variant);
          const changed = [...words];
          changed[index] = variant;
          const full = changed.join("");
          if (!seen.has(full)) {
            seen.add(full);
            out.push(full);
            if (out.length >= max) break;
          }
        }
        if (out.length >= max) break;
      }
      frontier = next;
    }
  }
  return out.slice(0, max);
}

function latinSurname(name: string): string {
  const withoutDiacritics = String(name ?? "").normalize("NFKD").replace(
    /\p{M}/gu,
    "",
  );
  const words = cleanLatinName(withoutDiacritics).split(/\s+/u).filter(Boolean);
  return (words.at(-1) ?? "").toLowerCase();
}

export function soundAgrees(hebrewName: string, englishName: string): boolean {
  const score = nameSoundScore(hebrewName, [englishName]);
  if (score >= 0.6) return true;
  if (score < 0.4) return false;
  const surname = latinSurname(englishName);
  if (!surname) return false;
  const headingSkeletons = new Set(skeletonWordsWithHe(hebrewName, true));
  return surnameSpellings(surname, 30).some((spelling) =>
    skeletonWordsWithHe(spelling, true).some((word) =>
      headingSkeletons.has(word)
    )
  );
}

function wordCount(name: string): number {
  return name.split(/[\s-]+/u).filter(Boolean).length;
}

export function deriveNliNames(
  englishName: string,
  parsed: ParsedNliAuthors,
): string[] {
  if (!parsed.headings.length) return [];
  const counts = new Map<string, number>();
  for (const candidate of parsed.headings) {
    counts.set(candidate, (counts.get(candidate) ?? 0) + 1);
  }
  let heading = "";
  let highest = 0;
  for (const candidate of parsed.headings) {
    const count = counts.get(candidate) ?? 0;
    if (count <= highest) continue;
    heading = candidate;
    highest = count;
  }
  const latinWords = wordCount(cleanLatinName(englishName));
  if (!heading || highest / parsed.headings.length < 0.6) return [];
  if (wordCount(heading) < Math.min(2, latinWords)) return [];
  if (!soundAgrees(heading, englishName)) return [];
  return spellingVariants(heading);
}

/** Broaden an author query by removing initials and suffix tokens. */
export function stripNameInitials(englishName: string): string {
  return englishName.split(/\s+/u)
    .map((token) => token.replace(/^[,;]+|[,;]+$/g, ""))
    .filter((token) =>
      token !== "" && !/^(?:\p{L}\.)+$/u.test(token) &&
      !/^\p{L}$/u.test(token) && !/^(?:jr|sr|ii|iii)\.?$/i.test(token)
    )
    .join(" ");
}

export function nameGuardOk(englishName: string): boolean {
  const tokens = String(englishName ?? "").split(/[\s-]+/u).filter(Boolean);
  return tokens.every((raw) => {
    const token = raw.replace(/^[,;:()\[\]{}]+|[,;:()\[\]{}]+$/g, "");
    if (/^(?:\p{L}\.)+$/u.test(token) || /^\p{L}$/u.test(token)) return false;
    const bare = token.replace(/\.$/, "").toLowerCase();
    return !new Set(["jr", "sr", "ii", "iii"]).has(bare);
  });
}

async function injectedFetch(
  url: string,
  init: RequestInit,
  fetchFn: typeof fetch,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 18000);
  try {
    return await fetchFn(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchNliAuthor(
  englishName: string,
  fetchFn: typeof fetch = fetch,
): Promise<{ records: number; names: string[] }> {
  const query = nliAuthorQuery(englishName);
  if (!query) return { records: 0, names: [] };
  const params = new URLSearchParams({
    version: "1.2",
    operation: "searchRetrieve",
    query,
    maximumRecords: "50",
    recordSchema: "marcxml",
  });
  const url = `${NLI_SRU}?${params}`;
  const init: RequestInit = {
    method: "GET",
    headers: { Accept: "application/xml,text/xml" },
  };
  const response = fetchFn === globalThis.fetch
    ? await fetchRetry(url, init, 18000)
    : await injectedFetch(url, init, fetchFn);
  if (!response.ok) {
    await response.body?.cancel();
    throw new ProviderError(`${new URL(url).host} returned ${response.status}`);
  }
  const parsed = parseNliAuthorRecords(await response.text());
  return {
    records: parsed.records,
    names: deriveNliNames(englishName, parsed),
  };
}

/** Count Hebrew-language NLI records for one resolved Hebrew author name. */
export async function nliHebrewRecordCount(name: string): Promise<number> {
  const query = nliHebrewNameQuery(name);
  if (!query) return 0;
  const params = new URLSearchParams({
    version: "1.2",
    operation: "searchRetrieve",
    query,
    maximumRecords: "50",
    recordSchema: "marcxml",
  });
  const url = `${NLI_SRU}?${params}`;
  const response = await fetchRetry(
    url,
    {
      method: "GET",
      headers: { Accept: "application/xml,text/xml" },
    },
    18000,
  );
  if (!response.ok) {
    await response.body?.cancel();
    throw new ProviderError(`${new URL(url).host} returned ${response.status}`);
  }
  return parseNliAuthorRecords(await response.text()).records;
}
