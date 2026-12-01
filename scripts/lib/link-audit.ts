import { sameAuthorSkeleton, soundAgrees } from "./nli-names.ts";
import { titleVerdict } from "./title-rules.ts";

const HEBREW = /[\u0590-\u05ff]/;
const ADAPTATION = /\b(graphic\s+novel|adaptation|adapted|manga|comics?)\b/i;

export type Reason =
  | "non_hebrew_edition"
  | "author_mismatch"
  | "adaptation_marker"
  | "title_differ"
  | "no_original";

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
  return soundAgrees(heading, author) ||
    stored.some((name) => sameAuthorSkeleton(heading, name)) ||
    (versoAuthor !== undefined && sameLatinName(versoAuthor, author));
}

export function auditLink(input: AuditLinkInput): AuditResult {
  const reasons: Reason[] = [];
  const editionAuthor = input.edition.author ?? "";
  if (!HEBREW.test(input.edition.title) && !HEBREW.test(editionAuthor)) {
    reasons.push("non_hebrew_edition");
  }

  const nliHeading = input.nli?.author ?? "";
  const heading = HEBREW.test(nliHeading)
    ? nliHeading
    : HEBREW.test(editionAuthor)
    ? editionAuthor
    : null;
  const headingSource = heading === null
    ? null
    : HEBREW.test(nliHeading)
    ? "nli" as const
    : "simania" as const;
  const authors = input.work.original_authors
    .map((author) => String(author ?? "").trim()).filter(Boolean);
  if (
    heading && authors.length > 0 &&
    !authors.some((author) =>
      authorAgrees(
        heading,
        author,
        input.storeNames[author] ?? [],
        input.nli?.versoAuthor,
      )
    )
  ) reasons.push("author_mismatch");

  const originals = [input.nli?.title, input.wd?.title]
    .map((title) => String(title ?? "").trim()).filter(Boolean);
  const workHasMarker = ADAPTATION.test(input.work.original_title);
  const bridgeHasMarker = originals.some((title) => ADAPTATION.test(title));
  if (workHasMarker !== bridgeHasMarker) reasons.push("adaptation_marker");

  if (originals.length === 0) {
    reasons.push("no_original");
  } else if (
    !originals.some((original) =>
      titleVerdict(
        input.work.original_title,
        original,
        { siblingTitles: input.siblingTitles ?? [] },
      ).verdict === "agree"
    )
  ) reasons.push("title_differ");

  return {
    suspect: reasons.some((reason) => reason !== "no_original"),
    reasons,
    heading,
    heading_source: headingSource,
  };
}
