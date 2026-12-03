// Title rules (S55): does an English work title and a candidate original title
// name the same single work? Pure and deterministic: no I/O, no network.
// Every rule is a general class; no specific book appears here.
import {
  normalize,
  similarity,
} from "../utils.ts";

export type TitleVerdict = "agree" | "differ" | "unknown";
export type TitleRule =
  | "exact"
  | "subtitle_only"
  | "adaptation"
  | "numeral"
  | "omnibus"
  | "companion"
  | "shared_prefix"
  | "extension"
  | "shared_suffix"
  | "not_english"
  | "similar"
  | "dissimilar";

export interface TitleContext {
  /** original_title of OTHER works by the same author, as known to the caller (may be empty). */
  siblingTitles?: string[];
}

const ARTICLE = /^(the|a|an)$/;

/** Words of a title before the leading-article rule, with `&` treated as "and". */
function rawWords(title: string): string[] {
  return String(title ?? "")
    .replace(/\u05be/g, " ")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[\u0591-\u05c7]/g, "")
    .replace(/&/g, " and ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .split(" ")
    .filter(Boolean);
}

/** Normalised words: lowercase, one leading article dropped. */
function normWords(title: string): string[] {
  const words = rawWords(title).map((w) => w.toLowerCase());
  return words.length > 1 && ARTICLE.test(words[0]) ? words.slice(1) : words;
}

const NON_ASCII_LATIN = /[À-ɏḀ-ỿ]/;

/** Same tokenisation as `normWords`, but NFC and diacritics kept. */
function rawWordsDiacritic(title: string): string[] {
  return String(title ?? "")
    .replace(/\u05be/g, " ")
    .normalize("NFC")
    .replace(/[\u0591-\u05c7]/g, "")
    .replace(/&/g, " and ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .split(" ")
    .filter(Boolean);
}

function diacWords(title: string): string[] {
  const words = rawWordsDiacritic(title).map((w) => w.toLowerCase());
  return words.length > 1 && ARTICLE.test(words[0]) ? words.slice(1) : words;
}

function remainderHasNonAsciiLatin(words: string[]): boolean {
  return words.some((w) => NON_ASCII_LATIN.test(w));
}

/** When exactly one remainder side carries non-ASCII Latin, do not block. */
function singleSidedNonLatinRemainder(a: string[], b: string[]): boolean {
  const left = remainderHasNonAsciiLatin(a);
  const right = remainderHasNonAsciiLatin(b);
  return left !== right;
}

function norm(title: string): string {
  return normalize(String(title ?? "").replace(/&/g, " and "));
}

// ---------------------------------------------------------------- numbers

const MARKER_WORDS = new Set([
  "part",
  "book",
  "volume",
  "vol",
  "no",
  "number",
  "chapter",
  "season",
  "episode",
  "tome",
]);
const EN_NUMBERS: Record<string, number> = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  first: 1,
  second: 2,
  third: 3,
  fourth: 4,
  fifth: 5,
  sixth: 6,
  seventh: 7,
  eighth: 8,
  ninth: 9,
  tenth: 10,
  eleventh: 11,
  twelfth: 12,
};
const ROMAN: Record<string, number> = {
  II: 2,
  III: 3,
  IV: 4,
  VI: 6,
  VII: 7,
  VIII: 8,
  IX: 9,
  XI: 11,
  XII: 12,
  XIII: 13,
  XIV: 14,
  XV: 15,
  XVI: 16,
  XVII: 17,
  XVIII: 18,
  XIX: 19,
  XX: 20,
  V: 5,
  X: 10,
};
const HE_ORDINALS: Record<string, number> = {
  ראשון: 1,
  ראשונה: 1,
  שני: 2,
  שנייה: 2,
  שניה: 2,
  שלישי: 3,
  שלישית: 3,
  רביעי: 4,
  רביעית: 4,
  חמישי: 5,
  חמישית: 5,
  שישי: 6,
  שישית: 6,
  שביעי: 7,
  שביעית: 7,
  שמיני: 8,
  שמינית: 8,
  תשיעי: 9,
  תשיעית: 9,
  עשירי: 10,
  עשירית: 10,
};
const HE_LETTER: Record<string, number> = {
  א: 1,
  ב: 2,
  ג: 3,
  ד: 4,
  ה: 5,
  ו: 6,
  ז: 7,
  ח: 8,
  ט: 9,
  י: 10,
};
const HE_LETTER_MARKERS = new Set(["חלק", "ספר", "כרך"]);

const isHebrew = (s: string) => /[֐-׿]/.test(s);

/** Numbers a title carries (see the contract section): sorted, unique. */
export function titleNumbers(title: string): number[] {
  const text = String(title ?? "")
    .replace(/\u05be/g, " ")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[\u0591-\u05c7]/g, "");
  const found = new Set<number>();

  const tokens = text.match(/[\p{L}\p{N}]+/gu) ?? [];
  tokens.forEach((word, i) => {
    if (/^\d+$/.test(word)) found.add(Number(word));
    const ordinal = word.match(/^(\d+)(?:st|nd|rd|th)$/i);
    if (ordinal) found.add(Number(ordinal[1]));
    const roman = ROMAN[word];
    if (roman !== undefined) {
      const single = word === "V" || word === "X";
      if (!single || (i > 0 && /^\p{L}+$/u.test(tokens[i - 1]))) {
        found.add(roman);
      }
    }
    const lower = word.toLowerCase();
    const n = EN_NUMBERS[lower];
    if (n !== undefined) {
      const near = [tokens[i - 1], tokens[i + 1]].some((w) =>
        w !== undefined && MARKER_WORDS.has(w.toLowerCase())
      );
      if (near) found.add(n);
    }
    const he = HE_ORDINALS[word.startsWith("ה") ? word.slice(1) : word] ??
      HE_ORDINALS[word];
    if (he !== undefined) found.add(he);
  });

  // "eleventh" / "twelfth" as two Hebrew words.
  for (
    const m of text.matchAll(
      /(?:^|[\s־-])ה?(אחד|אחת|שנים|שניים|שתים)[\s־-]+עשרה?(?![א-ת])/g,
    )
  ) {
    found.add(m[1] === "אחד" || m[1] === "אחת" ? 11 : 12);
  }

  // Hebrew letter numerals with geresh / gershayim, after a marker or as the last token.
  const hebrewTokens = text.split(/\s+/).map((t) =>
    t.replace(/^[^\p{L}]+|[,.:;()\[\]!?–—-]+$/gu, "")
  ).filter(Boolean);
  hebrewTokens.forEach((token, i) => {
    const single = token.match(/^([א-י])['׳]$/);
    const pair = token.match(/^י["״]([א-ב])$/);
    const value = single
      ? HE_LETTER[single[1]]
      : pair
      ? 10 + HE_LETTER[pair[1]]
      : undefined;
    if (value === undefined) return;
    if (
      i === hebrewTokens.length - 1 ||
      (i > 0 && HE_LETTER_MARKERS.has(hebrewTokens[i - 1]))
    ) {
      found.add(value);
    }
  });

  return [...found].sort((a, b) => a - b);
}

const SPLIT = /[:,(]| - | – /;
const SENTENCE_SPLIT = /[?!]\s+(?=\p{L})/u;

function splitMain(title: string): { main: string; tail: string } {
  const text = String(title ?? "");
  const at = text.search(SPLIT);
  return at < 0
    ? { main: text, tail: "" }
    : { main: text.slice(0, at), tail: text.slice(at) };
}

function splitSameOrSubtitle(title: string): { main: string; tail: string } {
  const text = String(title ?? "");
  const splitAt = text.search(SPLIT);
  const sentence = SENTENCE_SPLIT.exec(text);
  if (!sentence || (splitAt >= 0 && splitAt < sentence.index)) {
    return splitMain(text);
  }
  return {
    main: text.slice(0, sentence.index + 1),
    tail: text.slice(sentence.index + sentence[0].length),
  };
}

function seriesPositionSubtitle(long: string, short: string): boolean {
  const colon = String(long ?? "").indexOf(":");
  if (colon < 0) return false;
  const headWords = rawWords(long.slice(0, colon));
  if (headWords.length < 2) return false;
  const position = headWords[headWords.length - 1];
  if (!/^\d+$/.test(position) && !(position.toUpperCase() in ROMAN)) {
    return false;
  }
  const tail = long.slice(colon + 1).trim();
  return titleNumbers(tail).length === 0 &&
    titleNumbers(short).length === 0 && norm(tail) === norm(short);
}

function adaptWords(text: string): boolean {
  return /\b(graphic novel|manga|comics?)\b/.test(
    rawWords(text).join(" ").toLowerCase(),
  );
}

function adaptationConflict(a: string, b: string): boolean {
  return (adaptWords(splitMain(a).tail) && !adaptWords(b)) ||
    (adaptWords(splitMain(b).tail) && !adaptWords(a));
}

function numeralConflict(a: string, b: string): boolean {
  if (seriesPositionSubtitle(a, b) || seriesPositionSubtitle(b, a)) {
    return false;
  }
  const na = titleNumbers(a);
  const nb = titleNumbers(b);
  const same = na.length === nb.length && na.every((n, i) => n === nb[i]);
  if (same) return false;
  if (isHebrew(a) !== isHebrew(b)) return na.length > 0 && nb.length > 0;
  if (na.length > 0 && nb.length > 0) return true;
  const numbered = na.length > 0 ? a : b;
  return titleNumbers(splitMain(numbered).main).length > 0;
}

// --------------------------------------------------------------- omnibus

const OMNIBUS_MARKER =
  /\b(box set|boxed set|omnibus|trilogy|collection|complete series)\b/;
const OMNIBUS_RANGE = /\b(books?|volumes?|vol)\.?\s*\d+\s*[-‐-―−]\s*\d+/i;

function hasOmnibusMarker(text: string): boolean {
  return OMNIBUS_MARKER.test(rawWords(text).join(" ").toLowerCase()) ||
    OMNIBUS_RANGE.test(String(text ?? "").normalize("NFKD"));
}

function isOmnibus(title: string, siblings: string[]): boolean {
  if (hasOmnibusMarker(title)) return true;
  if (!siblings.length) return false;
  const parts = String(title ?? "").split(/\s+(?:and|&|\+)\s+/i).map((p) =>
    p.trim()
  ).filter(Boolean);
  if (parts.length < 2) return false;
  return parts.every((part) =>
    siblings.some((s) => similarity(part, s) >= 0.72)
  );
}

// ------------------------------------------------------------- companion

const COMPANION_PHRASES = [
  "history of",
  "companion to",
  "guide to",
  "making of",
  "art of",
  "notes on",
];

function companionPhrases(title: string): Set<string> {
  const padded = ` ${rawWords(title).join(" ").toLowerCase()} `;
  return new Set(COMPANION_PHRASES.filter((p) => padded.includes(` ${p} `)));
}

/** Words longer than 2 characters, other than "the" and "and". */
function significantWords(title: string): string[] {
  return normWords(title).filter((w) =>
    w.length > 2 && w !== "the" && w !== "and"
  );
}

/** The companion is about the other title: all its significant words appear on the phrase side. */
function overlapGate(phraseSide: string, plainSide: string): boolean {
  const have = new Set(normWords(phraseSide));
  return significantWords(plainSide).every((w) => have.has(w));
}

function companionConflict(a: string, b: string): boolean {
  const pa = companionPhrases(a);
  const pb = companionPhrases(b);
  const conflicts = (
    phraseSide: string,
    plainSide: string,
    phrases: Set<string>,
    otherPhrases: Set<string>,
  ): boolean => {
    if (![...phrases].some((p) => !otherPhrases.has(p))) return false;
    if (!overlapGate(phraseSide, plainSide)) return false;
    const { main, tail } = splitMain(phraseSide);
    const tailWords = rawWords(tail).map((word) => word.toLowerCase());
    const descriptorSubtitle = tail && norm(main) &&
      norm(main) === norm(mainOf(plainSide)) &&
      companionPhrases(main).size === 0 &&
      (tailWords[0] === "a" || tailWords[0] === "an") &&
      !overlapGate(tail, main);
    return !descriptorSubtitle;
  };
  return conflicts(a, b, pa, pb) || conflicts(b, a, pb, pa);
}

// ------------------------------------------------------- omnibus: split

function mainOf(title: string): string {
  return splitMain(title).main;
}

function agreesWithPart(part: string, candidate: string): boolean {
  return sameOrSubtitle(part, candidate) !== null ||
    Math.max(
        similarity(part, candidate),
        similarity(mainOf(part), mainOf(candidate)),
      ) >= 0.6;
}

function splitOmnibus(workTitle: string, candidate: string): boolean {
  const text = String(workTitle ?? "");
  const m = / (?:&|\/|\+|and) /i.exec(text);
  if (!m) return false;
  const splitAt = text.search(SPLIT);
  if (
    splitAt >= 0 && m.index > splitAt && norm(mainOf(workTitle)) &&
    norm(mainOf(workTitle)) === norm(mainOf(candidate))
  ) return false;
  const parts = [text.slice(0, m.index), text.slice(m.index + m[0].length)]
    .map((p) => p.trim());
  const sig = parts.map(significantWords);
  const [n1, n2] = [sig[0].length, sig[1].length];
  const strong = m[0] === " / " || m[0] === " & ";
  if (n1 < 1 || n2 < 1 || (!strong && n1 < 2 && n2 < 2)) return false;
  const agreeing = parts.filter((p) => agreesWithPart(p, candidate)).length;
  if (agreeing === 2) {
    if (!strong || n2 < 2) return false;
    if (sameOrSubtitle(workTitle, candidate) !== null) return false;
    const words = parts.map(normWords);
    let shared = 0;
    while (
      shared < words[0].length && shared < words[1].length &&
      words[0][shared] === words[1][shared]
    ) shared++;
    if (shared < 1) return false;
    const have = new Set(normWords(candidate));
    return words.some((part) => {
      const beyond = part.slice(shared).filter((word) =>
        word.length > 2 && word !== "the" && word !== "and"
      );
      return beyond.length > 0 && beyond.every((word) => !have.has(word));
    });
  }
  if (agreeing !== 1) return false;
  if (sameOrSubtitle(workTitle, candidate) !== null) return false;
  const have = new Set(normWords(candidate));
  return !sig.flat().every((w) => have.has(w));
}

// ---------------------------------------------------------- shared prefix

function numberLike(word: string): boolean {
  return /^\d+$/.test(word) || word in EN_NUMBERS || MARKER_WORDS.has(word) ||
    word.toUpperCase() in ROMAN;
}

function numberValues(words: string[]): number[] {
  const values = words.map((w) =>
    /^\d+$/.test(w) ? Number(w) : EN_NUMBERS[w] ?? ROMAN[w.toUpperCase()]
  ).filter((n): n is number => n !== undefined);
  return [...new Set(values)].sort((x, y) => x - y);
}

function sharedPrefixConflict(a: string, b: string): boolean {
  const wa = normWords(a.replace(/['’ʼ]/g, ""));
  const wb = normWords(b.replace(/['’ʼ]/g, ""));
  let k = 0;
  while (k < wa.length && k < wb.length && wa[k] === wb[k]) k++;
  if (k < 2 || k === wa.length || k === wb.length) return false;
  const ra = wa.slice(k);
  const rb = wb.slice(k);
  const sa = ra.join(" ").replace(/s$/, "");
  const sb = rb.join(" ").replace(/s$/, "");
  if (sa === sb) return false;
  if (similarity(ra.join(" "), rb.join(" ")) >= 0.6) return false;
  if (spellingVariant(ra, rb)) return false;
  const da = diacWords(a.replace(/['’ʼ]/g, ""));
  const db = diacWords(b.replace(/['’ʼ]/g, ""));
  if (
    da.length === wa.length && db.length === wb.length &&
    singleSidedNonLatinRemainder(da.slice(k), db.slice(k))
  ) {
    return false;
  }
  // The same number written two ways ("two" / "2") is not a different work.
  if (ra.every(numberLike) && rb.every(numberLike)) {
    const va = numberValues(ra);
    const vb = numberValues(rb);
    if (va.length > 0 && va.join() === vb.join()) return false;
  }
  return true;
}

// --------------------------------------------------------------- extension

// Longer phrases precede their single-word suffixes.
const FORMAT_TAILS = [
  "a novel",
  "novel",
  "illustrated",
  "edition",
  "unabridged",
  "complete",
].map((tail) => tail.split(" "));

function extensionConflict(work: string, candidate: string): boolean {
  if (SPLIT.test(work) || SPLIT.test(candidate)) return false;
  const wa = normWords(work);
  const wb = normWords(candidate);
  if (wb.length <= wa.length || !wa.every((w, i) => w === wb[i])) {
    return false;
  }
  let extra = wb.slice(wa.length);
  while (extra.length > 0) {
    const tail = FORMAT_TAILS.find((words) =>
      words.length <= extra.length &&
      words.every((w, i) => w === extra[extra.length - words.length + i])
    );
    if (!tail) break;
    extra = extra.slice(0, -tail.length);
  }
  if (extra.length === 0) return false;
  return !(extra.length === 3 && extra[0] === "and" &&
    extra[1] === "other" && extra[2].endsWith("s"));
}

// ----------------------------------------------------------- shared suffix

function levenshtein(a: string, b: string): number {
  let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    for (let j = 1; j <= b.length; j++) {
      current[j] = Math.min(
        current[j - 1] + 1,
        previous[j] + 1,
        previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
    previous = current;
  }
  return previous[b.length];
}

function spellingVariant(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((word, i) =>
    word === b[i] ||
    (word.length >= 4 && b[i].length >= 4 && levenshtein(word, b[i]) <= 2)
  );
}

function sharedSuffixConflict(a: string, b: string): boolean {
  const wa = normWords(a);
  const wb = normWords(b);
  let k = 0;
  while (
    k < wa.length && k < wb.length &&
    wa[wa.length - 1 - k] === wb[wb.length - 1 - k]
  ) k++;
  if (k < 2 || k === wa.length || k === wb.length) return false;
  const ha = wa.slice(0, -k);
  const hb = wb.slice(0, -k);
  const sa = ha.join(" ");
  const sb = hb.join(" ");
  if (sa.replace(/s$/, "") === sb.replace(/s$/, "")) return false;
  const da = diacWords(a);
  const db = diacWords(b);
  if (
    da.length === wa.length && db.length === wb.length &&
    singleSidedNonLatinRemainder(da.slice(0, -k), db.slice(0, -k))
  ) {
    return false;
  }
  return !spellingVariant(ha, hb) && similarity(sa, sb) < 0.6;
}

// ------------------------------------------------------------------ rules

/** A step-2 rule that forbids the match, or null. Order: adaptation, numeral, omnibus, companion, shared_prefix, extension, shared_suffix. */
export function titleBlock(
  workTitle: string,
  candidate: string,
  ctx: TitleContext = {},
): TitleRule | null {
  if (adaptationConflict(workTitle, candidate)) return "adaptation";
  if (numeralConflict(workTitle, candidate)) return "numeral";
  if (
    isOmnibus(workTitle, ctx.siblingTitles ?? []) &&
    norm(workTitle) !== norm(candidate)
  ) return "omnibus";
  if (splitOmnibus(workTitle, candidate)) return "omnibus";
  if (companionConflict(workTitle, candidate)) return "companion";
  if (sharedPrefixConflict(workTitle, candidate)) return "shared_prefix";
  if (extensionConflict(workTitle, candidate)) return "extension";
  if (sharedSuffixConflict(workTitle, candidate)) return "shared_suffix";
  return null;
}

function tailIsSeriesPosition(tail: string): boolean {
  const words = normWords(tail);
  if (words.length === 0) return false;
  const withoutMarker = MARKER_WORDS.has(words[0]) ? words.slice(1) : words;
  return withoutMarker.length === 1 &&
    numberValues(withoutMarker).length === 1;
}

function tailIsPlain(tail: string, short: string): boolean {
  if (adaptWords(tail) && !adaptWords(short)) return false;
  if (companionPhrases(tail).size > 0 || hasOmnibusMarker(tail)) return false;
  const words = rawWords(tail).map((word) => word.toLowerCase());
  const startsAddedWorks = words.length > 1 &&
    (words[0] === "with" || words[0] === "and" || words[0] === "plus") &&
    !(words[0] === "and" && words[1] === "other");
  if (startsAddedWorks) return false;
  const numbers = titleNumbers(tail);
  return numbers.length === 0 ||
    (titleNumbers(short).length === 0 && tailIsSeriesPosition(tail));
}

export function sameOrSubtitle(
  workTitle: string,
  candidate: string,
): "exact" | "subtitle_only" | null {
  const a = norm(workTitle);
  const b = norm(candidate);
  if (a && a === b) return "exact";
  if (
    seriesPositionSubtitle(workTitle, candidate) ||
    seriesPositionSubtitle(candidate, workTitle)
  ) return "subtitle_only";
  for (
    const [long, short] of [[workTitle, candidate], [candidate, workTitle]]
  ) {
    const { main, tail } = splitSameOrSubtitle(long);
    if (
      tail && norm(main) && norm(main) === norm(short) &&
      tailIsPlain(tail, short)
    ) return "subtitle_only";
    const colon = String(long ?? "").indexOf(":");
    if (colon >= 0) {
      const cMain = long.slice(0, colon);
      const cTail = long.slice(colon + 1);
      const tailWords = rawWords(cTail).map((word) => word.toLowerCase());
      if (
        norm(cMain) && norm(cMain) === norm(short) &&
        companionPhrases(cTail).size > 0 &&
        (tailWords[0] === "a" || tailWords[0] === "an") &&
        !overlapGate(cTail, short) && !hasOmnibusMarker(cTail) &&
        !adaptWords(cTail) && titleNumbers(cTail).length === 0
      ) return "subtitle_only";
    }
  }
  return null;
}

const FUNCTION_WORDS = new Set([
  "of",
  "the",
  "and",
  "to",
  "in",
  "on",
  "with",
  "for",
  "a",
  "an",
  "is",
  "my",
  "your",
  "his",
  "her",
  "from",
  "at",
  "by",
]);

export function looksEnglish(title: string): boolean {
  const text = String(title ?? "");
  if (/[^\p{Script=Latin}\P{L}]/u.test(text)) return false;
  return rawWords(text).some((w) => FUNCTION_WORDS.has(w.toLowerCase()));
}

export function titleVerdict(
  workTitle: string,
  candidate: string,
  ctx: TitleContext = {},
): { verdict: TitleVerdict; rule: TitleRule; score: number } {
  const same = sameOrSubtitle(workTitle, candidate);
  if (same) return { verdict: "agree", rule: same, score: 1 };
  const block = titleBlock(workTitle, candidate, ctx);
  if (block) return { verdict: "differ", rule: block, score: 0 };
  if (!looksEnglish(candidate)) {
    return { verdict: "unknown", rule: "not_english", score: 0 };
  }
  const score = Math.max(
    similarity(workTitle, candidate),
    similarity(splitMain(workTitle).main, splitMain(candidate).main),
  );
  const have = new Set(normWords(candidate));
  const significant = significantWords(workTitle);
  const covered = significant.length > 0 &&
    significant.every((w) => have.has(w));
  return score >= 0.6 || covered
    ? { verdict: "agree", rule: "similar", score }
    : { verdict: "differ", rule: "dissimilar", score };
}
