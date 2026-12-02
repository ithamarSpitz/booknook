import { assert, assertEquals } from "jsr:@std/assert@1";
import { MATCHER_VERSION } from "../../supabase/functions/_shared/match/version.ts";
import {
  auditLink,
  normalizeHeading,
  sameLatinName,
} from "../../scripts/lib/link-audit.ts";
import {
  auditLink as auditLinkShared,
  normalizeHeading as normalizeHeadingShared,
  sameLatinName as sameLatinNameShared,
} from "../../supabase/functions/_shared/match/audit.ts";
import {
  authorAgreesWithWork,
  authorNamesFromLinks,
  authorVariants,
  titleMatches,
} from "../../scripts/lib/rematch.ts";
import {
  authorAgreesWithWork as authorAgreesWithWorkShared,
  authorNamesFromLinks as authorNamesFromLinksShared,
  authorVariants as authorVariantsShared,
} from "../../supabase/functions/_shared/match/author.ts";
import { titleMatches as titleMatchesShared } from "../../supabase/functions/_shared/match/titles.ts";
import {
  decideMissedTranslation,
  type EvidenceClass,
  type MeasureProviders,
  type WorkDecision,
} from "../../scripts/measure-links.ts";
import {
  decideMissedTranslation as decideMissedTranslationShared,
} from "../../supabase/functions/_shared/match/decide.ts";
import {
  deriveNliNames,
  fetchNliAuthor,
  nameGuardOk,
  nliAuthorQuery,
  parseNliAuthorRecords,
  sameAuthorSkeleton,
  skeletonWords,
  soundAgrees,
  spellingVariants,
} from "../../scripts/lib/nli-names.ts";
import {
  deriveNliNames as deriveNliNamesShared,
  fetchNliAuthor as fetchNliAuthorShared,
  nameGuardOk as nameGuardOkShared,
  nliAuthorQuery as nliAuthorQueryShared,
  parseNliAuthorRecords as parseNliAuthorRecordsShared,
  sameAuthorSkeleton as sameAuthorSkeletonShared,
  skeletonWords as skeletonWordsShared,
  soundAgrees as soundAgreesShared,
  spellingVariants as spellingVariantsShared,
} from "../../supabase/functions/_shared/match/nli-names.ts";
import {
  blockReason,
  createNliAuthorMemo,
  createPageProvider,
  fetchPageOriginal,
} from "../../scripts/lib/page-provider.ts";
import {
  blockReason as blockReasonShared,
  createNliAuthorMemo as createNliAuthorMemoShared,
  createPageProvider as createPageProviderShared,
  fetchPageOriginal as fetchPageOriginalShared,
} from "../../supabase/functions/_shared/match/page-provider.ts";
import {
  fetchSimaniaPage,
  pageOriginal,
  pageOriginalTitle,
  simaniaPageUrl,
} from "../../scripts/lib/simania-page.ts";
import {
  fetchSimaniaPage as fetchSimaniaPageShared,
  pageOriginal as pageOriginalShared,
  pageOriginalTitle as pageOriginalTitleShared,
  simaniaPageUrl as simaniaPageUrlShared,
} from "../../supabase/functions/_shared/match/simania-page.ts";
import {
  looksEnglish,
  sameOrSubtitle,
  titleBlock,
  titleNumbers,
  titleVerdict,
} from "../../scripts/lib/title-rules.ts";
import {
  looksEnglish as looksEnglishShared,
  sameOrSubtitle as sameOrSubtitleShared,
  titleBlock as titleBlockShared,
  titleNumbers as titleNumbersShared,
  titleVerdict as titleVerdictShared,
} from "../../supabase/functions/_shared/match/title-rules.ts";

Deno.test("MATCHER_VERSION is a positive integer", () => {
  assert(Number.isInteger(MATCHER_VERSION));
  assert(MATCHER_VERSION > 0);
});

Deno.test("moved exports are the same function objects via scripts re-exports", () => {
  assertEquals(titleBlock, titleBlockShared);
  assertEquals(titleVerdict, titleVerdictShared);
  assertEquals(sameOrSubtitle, sameOrSubtitleShared);
  assertEquals(titleNumbers, titleNumbersShared);
  assertEquals(looksEnglish, looksEnglishShared);
  assertEquals(sameAuthorSkeleton, sameAuthorSkeletonShared);
  assertEquals(soundAgrees, soundAgreesShared);
  assertEquals(nameGuardOk, nameGuardOkShared);
  assertEquals(pageOriginal, pageOriginalShared);
  assertEquals(fetchPageOriginal, fetchPageOriginalShared);
  assertEquals(authorAgreesWithWork, authorAgreesWithWorkShared);
  assertEquals(titleMatches, titleMatchesShared);
  assertEquals(auditLink, auditLinkShared);
  assertEquals(decideMissedTranslation, decideMissedTranslationShared);
});

Deno.test("_shared/match has no forbidden imports or Deno file I/O", async () => {
  const root = new URL("../../supabase/functions/_shared/match/", import.meta.url);
  const forbiddenImport = /(?:from|import)\s+["'](?:npm:|node:|.*\/scripts\/)/;
  const forbiddenDeno = /\bDeno\.(?:readTextFile|writeTextFile|Command)\b/;
  for await (const entry of Deno.readDir(root)) {
    if (!entry.isFile || !entry.name.endsWith(".ts")) continue;
    const text = await Deno.readTextFile(new URL(entry.name, root));
    assert(!forbiddenImport.test(text), `${entry.name} has a forbidden import`);
    assert(!forbiddenDeno.test(text), `${entry.name} uses forbidden Deno I/O`);
  }
});

// Type-only smoke: re-exports preserve exported types.
const _measureProviders: MeasureProviders | null = null;
const _workDecision: WorkDecision | null = null;
const _evidence: EvidenceClass | null = null;
void _measureProviders;
void _workDecision;
void _evidence;
void authorVariants;
void authorNamesFromLinks;
void deriveNliNames;
void fetchNliAuthor;
void nliAuthorQuery;
void parseNliAuthorRecords;
void skeletonWords;
void spellingVariants;
void blockReason;
void createNliAuthorMemo;
void createPageProvider;
void fetchSimaniaPage;
void pageOriginalTitle;
void simaniaPageUrl;
void normalizeHeading;
void sameLatinName;