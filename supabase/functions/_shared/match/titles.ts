import { similarity } from "../utils.ts";
import {
  sameOrSubtitle,
  titleBlock,
  type TitleContext,
} from "./title-rules.ts";

const TITLE_SCORE = 0.72;

function strip(title: string): string {
  let value = String(title ?? "").replace(/\([^)]*\)/g, "");
  const colon = value.indexOf(":");
  if (colon >= 0) value = value.slice(0, colon);
  return value.trim().replace(/^the\s+/i, "").trim();
}

export function titleMatches(
  englishTitle: string,
  original: string,
  ctx?: TitleContext,
): boolean {
  if (titleBlock(englishTitle, original, ctx)) return false;
  if (sameOrSubtitle(englishTitle, original)) return true;
  return similarity(englishTitle, original) >= TITLE_SCORE ||
    similarity(strip(englishTitle), strip(original)) >= TITLE_SCORE;
}