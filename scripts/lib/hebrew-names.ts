import {
  type AuthorStore,
  type FoundAuthor,
  nameKey,
  soundNames,
} from "../../supabase/functions/_shared/authors.ts";

const THIRTY_DAYS = 30 * 86_400_000;

export type UnknownAuthors = {
  /** Names that need a Wikidata lookup, in input order. */
  unknown: string[];
  /** Store rows found for each looked-up name. */
  known: Map<string, FoundAuthor | null>;
};

/**
 * Picks the authors that need Wikidata: no row, a stale row (checked more than
 * 30 days ago), or a never-checked row without a Hebrew name.
 */
export async function pickUnknownAuthors(
  names: Iterable<string>,
  store: Pick<AuthorStore, "find">,
  now: () => Date,
): Promise<UnknownAuthors> {
  const unknown: string[] = [];
  const known = new Map<string, FoundAuthor | null>();
  for (const name of new Set(names)) {
    const key = nameKey(name);
    if (!key) continue;
    const found = await store.find("en", key);
    known.set(name, found);
    const checked = found?.wikidata_checked_at
      ? new Date(found.wikidata_checked_at).getTime()
      : null;
    const stale = checked !== null && now().getTime() - checked > THIRTY_DAYS;
    const hasHebrew = found?.names.some((row) => row.lang === "he") ?? false;
    if (!found || stale || (checked === null && !hasHebrew)) {
      unknown.push(name);
    }
  }
  return { unknown, known };
}

export type HebrewNameDeps = {
  /** Read store for the DB names. */
  store: Pick<AuthorStore, "find">;
  /** Store handed to `soundNames` (it decides whether writes happen). */
  soundStore?: AuthorStore;
  /** Strict Wikidata label lookup for the English name, tried after DB names. */
  strictLabel?: (englishName: string) => Promise<string | null>;
  /** This run's Wikidata answers for the name. */
  wikidataAnswers: (name: string) => string[] | undefined;
  /** Sound lookup for the English name. */
  sound: (name: string) => Promise<string | null>;
  now: () => Date;
  /** Called with the failing step before the error propagates. */
  onFailure?: (step: "db" | "wikidata" | "sound", error: unknown) => void;
};

/**
 * Hebrew names of an English author: DB names (non-wikidata sources first),
 * then the strict Wikidata label (when provided), then this run's Wikidata
 * batch answers, then, only if all are empty, the sound lookup.
 */
export async function resolveHebrewNames(
  name: string,
  deps: HebrewNameDeps,
): Promise<string[]> {
  if (!name) return [];
  let found: FoundAuthor | null;
  try {
    found = await deps.store.find("en", nameKey(name));
  } catch (error) {
    deps.onFailure?.("db", error);
    throw error;
  }
  const stored = (found?.names ?? [])
    .filter((row) => row.lang === "he")
    .sort((x, y) =>
      Number(x.source === "wikidata") - Number(y.source === "wikidata")
    )
    .map((row) => row.name);
  let strict: string[] = [];
  if (deps.strictLabel) {
    let label: string | null;
    try {
      label = await deps.strictLabel(name);
    } catch (error) {
      deps.onFailure?.("wikidata", error);
      throw error;
    }
    if (label) strict = [label];
  }
  const knownNames = [
    ...new Set([...stored, ...strict, ...(deps.wikidataAnswers(name) ?? [])]),
  ];
  if (knownNames.length > 0) return knownNames;
  try {
    return await soundNames(
      deps.soundStore ?? (deps.store as AuthorStore),
      name,
      deps.sound,
      deps.now,
    );
  } catch (error) {
    deps.onFailure?.("sound", error);
    throw error;
  }
}
