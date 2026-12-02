import { sameAuthor } from "../author-sound.ts";
import { nameSoundScore } from "../names.ts";
import { normalize, similarity } from "../utils.ts";

const NAME_SCORE = 0.8;

export function authorVariants(name: string): string[] {
  const collapse = (value: string) => value.trim().replace(/\s+/gu, " ");
  const source = String(name ?? "");
  const variants = [
    collapse(source.replace(/\([^)]*\)/gu, " ")),
    collapse(source.replace(/\S+\s*\(([^)]*)\)/gu, "$1")),
  ];
  return [...new Set(variants.filter(Boolean))];
}

export function authorAgreesWithWork(
  hebrewAuthor: string,
  englishAuthors: string[],
  knownHebrewNames: string[],
): boolean {
  if (!String(hebrewAuthor ?? "").trim()) return false;
  return authorVariants(hebrewAuthor).some((variant) =>
    nameSoundScore(variant, englishAuthors) >= 0.7 ||
    knownHebrewNames.some((name) => similarity(variant, name) >= 0.6) ||
    englishAuthors.some((name) => sameAuthor(variant, name))
  );
}

export function authorNamesFromLinks(
  pairs: { he: string; en: string }[],
): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const pair of pairs) {
    const he = String(pair.he ?? "").trim();
    if (!he || nameSoundScore(he, [pair.en]) < NAME_SCORE) continue;
    const key = normalize(pair.en);
    const names = out.get(key) ?? [];
    if (!names.includes(he)) names.push(he);
    out.set(key, names);
  }
  return out;
}