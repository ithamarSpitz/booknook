// Shared title-rule fixtures (S55). Every title, author and id is invented.
// match: Part 1 callers (titleBlock -> sameOrSubtitle -> similarity >= 0.72), with `siblings`.
// verdict / rule: the NLI guard result (titleVerdict), computed WITHOUT siblings.
import type {
  TitleRule,
  TitleVerdict,
} from "../../../scripts/lib/title-rules.ts";

export interface TitleCase {
  name: string;
  work: string;
  candidate: string;
  siblings?: string[];
  candidateScript?: "en" | "he";
  match: boolean;
  verdict: TitleVerdict;
  rule: TitleRule;
}

export const TITLE_CASES: TitleCase[] = [
  // Roman numerals
  { name: "roman numeral mismatch", work: "Queen Mara IV", candidate: "Queen Mara V", match: false, verdict: "differ", rule: "numeral" },
  { name: "roman numeral in main on one side", work: "Queen Mara IV", candidate: "Queen Mara", match: false, verdict: "differ", rule: "numeral" },
  { name: "roman numeral, one side without", work: "The Last Harbor II", candidate: "The Last Harbor", match: false, verdict: "differ", rule: "numeral" },
  { name: "roman numeral match with subtitle", work: "Queen Mara IV", candidate: "Queen Mara IV: The Long Winter", match: true, verdict: "agree", rule: "subtitle_only" },
  // English number words
  { name: "part one vs no number", work: "Alder Crown: Book One", candidate: "Alder Crown", match: true, verdict: "agree", rule: "subtitle_only" },
  { name: "different numbered subtitle tails", work: "Alder Crown: Book One", candidate: "Alder Crown: Book Two", match: false, verdict: "differ", rule: "numeral" },
  { name: "book two vs book 2", work: "Keepers of the Lantern, Book Two", candidate: "Keepers of the Lantern, Book 2", match: true, verdict: "agree", rule: "similar" },
  // Hebrew numerals across scripts (titleBlock only)
  { name: "hebrew ordinal same number", work: "King Sorel IV", candidate: "המלך סורל הרביעי", candidateScript: "he", match: false, verdict: "unknown", rule: "not_english" },
  { name: "hebrew ordinal other number", work: "King Sorel IV", candidate: "המלך סורל החמישי", candidateScript: "he", match: false, verdict: "differ", rule: "numeral" },
  { name: "hebrew gershayim same number", work: "The Ash Chronicles, Part 12", candidate: "כרוניקות האפר חלק י״ב", candidateScript: "he", match: false, verdict: "unknown", rule: "not_english" },
  { name: "hebrew gershayim other number", work: "The Ash Chronicles, Part 12", candidate: "כרוניקות האפר חלק י״א", candidateScript: "he", match: false, verdict: "differ", rule: "numeral" },
  // Omnibus
  { name: "omnibus by marker", work: "The Ember Tide Box Set", candidate: "Ember Tide", match: false, verdict: "differ", rule: "omnibus" },
  { name: "omnibus by trilogy subtitle", work: "Ember Tide: The Complete Trilogy", candidate: "Ember Tide", match: false, verdict: "differ", rule: "omnibus" },
  { name: "omnibus by range", work: "Glass Wing, Books 1-3", candidate: "Glass Wing", match: false, verdict: "differ", rule: "omnibus" },
  { name: "omnibus by siblings", work: "Ember Tide & Glass Wing", candidate: "Ember Tide", siblings: ["Ember Tide", "Glass Wing"], match: false, verdict: "differ", rule: "omnibus" },
  { name: "same omnibus is exact", work: "Ember Tide Box Set", candidate: "Ember Tide Box Set", match: true, verdict: "agree", rule: "exact" },
  // Complement: a single work shaped "X and Y"
  { name: "single work X and Y, no siblings", work: "Salt & Ash", candidate: "Salt and Ash", match: true, verdict: "agree", rule: "exact" },
  { name: "single work X and Y, one part a sibling", work: "Salt and Ash Wind", candidate: "Salt and Ash Wind", siblings: ["Salt"], match: true, verdict: "agree", rule: "exact" },
  // Companion
  { name: "companion history", work: "Hollow Crown: The History of Glass Wing", candidate: "Glass Wing", match: false, verdict: "differ", rule: "companion" },
  { name: "companion history part one", work: "Hollow Crown: The History of Glass Wing, Part One", candidate: "Glass Wing", match: false, verdict: "differ", rule: "companion" },
  { name: "companion art of", work: "The Art of Glass Wing", candidate: "Glass Wing", match: false, verdict: "differ", rule: "companion" },
  { name: "plain same title", work: "Glass Wing", candidate: "Glass Wing", match: true, verdict: "agree", rule: "exact" },
  // Shared prefix
  { name: "sibling stories", work: "The Riddle of the Grey Lamp", candidate: "The Riddle of the Silver Key", match: false, verdict: "differ", rule: "shared_prefix" },
  { name: "same story", work: "The Riddle of the Grey Lamp", candidate: "Riddle of the Grey Lamp", match: true, verdict: "agree", rule: "exact" },
  { name: "empty remainder, plain subtitle", work: "Hollow Crown", candidate: "Hollow Crown: The Iron Gate", match: true, verdict: "agree", rule: "subtitle_only" },
  { name: "empty remainder, numeral tail", work: "Hollow Crown", candidate: "Hollow Crown: Part 2", match: true, verdict: "agree", rule: "subtitle_only" },
  { name: "empty remainder, companion tail", work: "Hollow Crown", candidate: "Hollow Crown: The History of Iron Gate", match: false, verdict: "differ", rule: "companion" },
  { name: "adaptation marker after a separator on one side", work: "<Invented>: The Graphic Novel", candidate: "<Invented>", match: false, verdict: "differ", rule: "adaptation" },
  { name: "empty remainder, no separator", work: "Hollow Crown", candidate: "Hollow Crown Chronicles", match: false, verdict: "differ", rule: "extension" },
  // Subtitle and article
  { name: "subtitle only", work: "Orrin, Prince of Ash", candidate: "Orrin", match: true, verdict: "agree", rule: "subtitle_only" },
  { name: "article only", work: "The Glass Wing", candidate: "Glass Wing", match: true, verdict: "agree", rule: "exact" },
  // Non-English originals
  { name: "spanish-like original", work: "The Glass Wing", candidate: "El ala de cristal", match: false, verdict: "unknown", rule: "not_english" },
  { name: "german-like original", work: "The Iron Gate", candidate: "Das eiserne Tor", match: false, verdict: "unknown", rule: "not_english" },
  { name: "italian-like original", work: "The Winter Garden", candidate: "Il giardino d'inverno", match: false, verdict: "unknown", rule: "not_english" },
  { name: "norwegian-like original", work: "The Quiet Fjord", candidate: "Den stille fjorden", match: false, verdict: "unknown", rule: "not_english" },
  // Single English word (deliberately unknown unless exact)
  { name: "single word, not exact", work: "Glass Wing Rising", candidate: "Wingborn", match: false, verdict: "unknown", rule: "not_english" },
  { name: "single word, exact", work: "Wingborn", candidate: "Wingborn", match: true, verdict: "agree", rule: "exact" },
  // Similarity step
  { name: "multi-word english, dissimilar", work: "The Harbor Lights", candidate: "Winter of the Crow", match: false, verdict: "differ", rule: "dissimilar" },
  { name: "multi-word english, similar", work: "Keepers of the Grey Lamp", candidate: "Keepers of the Lamp", match: true, verdict: "agree", rule: "similar" },
  { name: "every significant word covered", work: "Lamp Keeper", candidate: "The Keeper of the Old Lamp and Sea", match: false, verdict: "agree", rule: "similar" },
  // S55b: shared_prefix plural remainder
  { name: "plural remainder is not a conflict", work: "Amber Door at Nine Gates", candidate: "Amber Door at Nine Gate", match: true, verdict: "agree", rule: "similar" },
  { name: "different remainders still conflict", work: "Amber Door: Rising", candidate: "Amber Door: Falling", match: false, verdict: "differ", rule: "shared_prefix" },
  // S55b: companion overlap gate
  { name: "companion phrase, foreign candidate without overlap", work: "The Art of Ember Tide", candidate: "Kunst von Morgen", match: false, verdict: "unknown", rule: "not_english" },
  { name: "world of is no longer a companion phrase", work: "The World of Moss Wren Hill", candidate: "Moss Wren Hill", match: true, verdict: "unknown", rule: "not_english" },
  // S55b: omnibus split
  { name: "split: full title agrees", work: "Ember Tide and the Glass Wing", candidate: "Ember Tide and the Glass Wing", match: true, verdict: "agree", rule: "exact" },
  { name: "split: series name alone is blocked", work: "Ember Tide and the Glass Wing", candidate: "Ember Tide", match: false, verdict: "differ", rule: "omnibus" },
  { name: "split: one-word last part agrees", work: "Ember, the Glass and the Crow", candidate: "Ember, the Glass and the Crow", match: true, verdict: "agree", rule: "exact" },
  { name: "split: two one-word parts never split", work: "Quill and Lantern", candidate: "Quill and Lantern", match: true, verdict: "agree", rule: "exact" },
  { name: "split: two-word parts vs part 2", work: "Ember Tide & Glass Wing", candidate: "Glass Wing", match: false, verdict: "differ", rule: "omnibus" },
  { name: "split: one-word first part vs part 2", work: "Ember & Glass Wing", candidate: "Glass Wing", match: false, verdict: "differ", rule: "omnibus" },
  // S55c: separator-aware split, extension and shared suffix
  { name: "split: slash one-word parts", work: "Quill / Lantern", candidate: "Quill", match: false, verdict: "differ", rule: "omnibus" },
  { name: "split: ampersand one-word parts", work: "Quill & Lantern", candidate: "Lantern", match: false, verdict: "differ", rule: "omnibus" },
  { name: "split: and one-word part alone", work: "Quill and Lantern", candidate: "Quill", match: false, verdict: "unknown", rule: "not_english" },
  { name: "extension: trailing sequel", work: "Ember Tide", candidate: "Ember Tide Returns", match: false, verdict: "differ", rule: "extension" },
  { name: "extension: novel format", work: "Ember Tide Lantern", candidate: "Ember Tide Lantern A Novel", match: true, verdict: "agree", rule: "similar" },
  { name: "extension: other tales", work: "Ember Tide", candidate: "Ember Tide and Other Tales", match: false, verdict: "agree", rule: "similar" },
  { name: "extension: separated tail", work: "Ember Tide", candidate: "Ember Tide: Returns", match: true, verdict: "agree", rule: "subtitle_only" },
  { name: "extension: shorter candidate", work: "Ember Tide Returns", candidate: "Ember Tide", match: true, verdict: "unknown", rule: "not_english" },
  { name: "suffix: different heads", work: "Zorven of Ember Vale", candidate: "Plitha of Ember Vale", match: false, verdict: "differ", rule: "shared_suffix" },
  { name: "suffix: spelling variant", work: "Zorven of Ember Vale", candidate: "Zorvan of Ember Vale", match: true, verdict: "agree", rule: "similar" },
  { name: "suffix: short heads", work: "Zab of Ember Vale", candidate: "Zed of Ember Vale", match: false, verdict: "differ", rule: "shared_suffix" },
  // S58b: added-work tails are not subtitles; "and other" remains exempt.
  { name: "added works after question", work: "Where Is the Beacon? with Silver Orchard and Hidden Meadow", candidate: "Where Is the Beacon?", match: false, verdict: "differ", rule: "omnibus" },
  { name: "plain words after question", work: "Where Is the Beacon? Quiet Signal Words", candidate: "Where Is the Beacon?", match: true, verdict: "agree", rule: "subtitle_only" },
  { name: "ampersand split stays omnibus", work: "Silver Orchard & Hidden Meadow", candidate: "Silver Orchard", match: false, verdict: "differ", rule: "omnibus" },
  { name: "and other subtitle exemption", work: "Silver Orchard: And Other Quiet Thoughts", candidate: "Silver Orchard", match: true, verdict: "agree", rule: "subtitle_only" },
  { name: "and other plural exemption", work: "Silver Orchard, and Other Moons", candidate: "Silver Orchard", match: true, verdict: "agree", rule: "subtitle_only" },
];
