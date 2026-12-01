import { sameAuthorSkeleton, soundAgrees } from "./nli-names.ts";
import { titleVerdict } from "./title-rules.ts";

const HEBREW = /[\u0590-\u05ff]/;
const HEBREW_LETTER = /[\u05d0-\u05ea]/;
const NIQQUD = /[\u0591-\u05c7]/g;
const ADAPTATION = /\b(graphic\s+novel|adaptation|adapted|manga|comics?)\b/i;

export type Reason =
  | "non_hebrew_edition"
  | "author_mismatch"
  | "adaptation_marker"
  | "title_differ"
  | "no_original"
  | InfoFlag;

export type InfoFlag = "nli_record_author_differs" | "title_unknown";

export interface AuditBridge {
  title: string;
  author?: string;
  versoAuthor?: string;
}

export interface AuditLinkInput {
  work: { original_title: string; original_authors: string[] };
  edition: { title: string; author: string | null };
  nli: AuditBridge | null;
  wd: { title: string } | null;
  storeNames: Record<string, string[]>;
  siblingTitles?: string[];
}

export interface AuditResult {
  suspect: boolean;
  reasons: Reason[];
  heading: string | null;
  heading_source: "nli" | "simania" | null;
}

function isDateOnlyPart(part: string): boolean {
  return /^[\d\s?.\-]+$/u.test(part);
}

export function normalizeHeading(raw: string): string {
  let text = String(raw ?? "").replace(NIQQUD, "");
  text = text.replace(/\([^)]*\)/g, "").trim();
  if (text.includes(",")) {
    const parts = text.split(",")
      .map((part) => part.trim())
      .filter((part) => part.length > 0 && !isDateOnlyPart(part));
    if (parts.length >= 2) {
      text = `${parts[1]} ${parts[0]}`;
    } else if (parts.length === 1) {
      text = parts[0];
    }
  }
  return text.replace(/\s+/g, " ").trim();
}

function latinWords(value: string): string[] {
  return String(value ?? "").normalize("NFKD").replace(/\p{M}/gu, "")
    .toLowerCase().split(/\s+/u)
    .map((word) => word.replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, ""))
    .filter(Boolean);
}

export function sameLatinName(left: string, right: string): boolean {
  const a = latinWords(left);
  const b = latinWords(right);
  if (!a.length || !b.length || a.at(-1) !== b.at(-1)) return false;
  return a.length < 2 || b.length < 2 || a[0] === b[0];
}

function authorAgrees(
  heading: string,
  author: string,
  stored: readonly string[],
  versoAuthor: string | undefined,
): boolean {
  if (HEBREW_LETTER.test(author)) {
    return sameAuthorSkeleton(heading, author);
  }
  return soundAgrees(heading, author) ||
    stored.some((name) => sameAuthorSkeleton(heading, name)) ||
    (versoAuthor !== undefined && sameLatinName(versoAuthor, author));
}

function hebrewHeading(raw: string): string | null {
  const trimmed = String(raw ?? "").trim();
  return trimmed && HEBREW_LETTER.test(trimmed)
    ? normalizeHeading(trimmed)
    : null;
}

function headingAgreesWithAny(
  heading: string | null,
  authors: string[],
  storeNames: Record<string, string[]>,
  versoAuthor: string | undefined,
): boolean {
  if (!heading) return false;
  return authors.some((author) =>
    authorAgrees(heading, author, storeNames[author] ?? [], versoAuthor)
  );
}

export function auditLink(input: AuditLinkInput): AuditResult {
  const reasons: Reason[] = [];
  const editionAuthor = input.edition.author ?? "";
  if (!HEBREW.test(input.edition.title) && !HEBREW.test(editionAuthor)) {
    reasons.push("non_hebrew_edition");
  }

  const nliHeading = hebrewHeading(input.nli?.author ?? "");
  const simaniaHeading = hebrewHeading(editionAuthor);
  const heading = nliHeading ?? simaniaHeading;
  const headingSource = heading === null
    ? null
    : nliHeading !== null
    ? "nli" as const
    : "simania" as const;

  const authors = input.work.original_authors
    .map((author) => String(author ?? "").trim()).filter(Boolean);

  const nliAgrees = headingAgreesWithAny(
    nliHeading,
    authors,
    input.storeNames,
    input.nli?.versoAuthor,
  );
  const simaniaAgrees = headingAgreesWithAny(
    simaniaHeading,
    authors,
    input.storeNames,
    input.nli?.versoAuthor,
  );

  const hasHebrewHeading = nliHeading !== null || simaniaHeading !== null;
  if (
    hasHebrewHeading && authors.length > 0 &&
    !nliAgrees && !simaniaAgrees
  ) {
    reasons.push("author_mismatch");
  } else if (simaniaAgrees && nliHeading !== null && !nliAgrees) {
    reasons.push("nli_record_author_differs");
  }

  const nliTitle = String(input.nli?.title ?? "").trim();
  const wdTitle = String(input.wd?.title ?? "").trim();
  const bridgeTitles = [nliTitle, wdTitle].filter(Boolean);
  const titleCheckTitles: string[] = [];
  if (nliTitle && !reasons.includes("nli_record_author_differs")) {
    titleCheckTitles.push(nliTitle);
  }
  if (wdTitle) titleCheckTitles.push(wdTitle);

  const workHasMarker = ADAPTATION.test(input.work.original_title);
  const bridgeHasMarker = bridgeTitles.some((title) => ADAPTATION.test(title));
  if (workHasMarker !== bridgeHasMarker) reasons.push("adaptation_marker");

  if (bridgeTitles.length === 0) {
    reasons.push("no_original");
  } else if (titleCheckTitles.length > 0) {
    const ctx = { siblingTitles: input.siblingTitles ?? [] };
    const verdicts = titleCheckTitles.map((original) =>
      titleVerdict(input.work.original_title, original, ctx).verdict
    );
    const hasAgree = verdicts.some((v) => v === "agree");
    const hasDiffer = verdicts.some((v) => v === "differ");
    const allUnknown = verdicts.every((v) => v === "unknown");

    if (hasDiffer && !hasAgree) {
      reasons.push("title_differ");
    } else if (allUnknown) {
      reasons.push("title_unknown");
    }
  }

  return {
    suspect: reasons.some((reason) =>
      reason !== "no_original" &&
      reason !== "nli_record_author_differs" &&
      reason !== "title_unknown"
    ),
    reasons,
    heading,
    heading_source: headingSource,
  };
}
