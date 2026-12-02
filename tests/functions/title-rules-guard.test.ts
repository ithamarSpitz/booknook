import { assert, assertEquals } from "jsr:@std/assert@1";
import { main, type RunDeps } from "../../scripts/rematch-cached.ts";
import {
  nliEnglishMismatch,
  nliVerdict,
} from "../../scripts/lib/nli-english-mismatch.ts";
import { memoryAuthorStore } from "../../scripts/lib/link-proposal.ts";
import type { RematchWork } from "../../scripts/lib/rematch.ts";
import { TITLE_CASES } from "./fixtures/title-rules-cases.ts";

for (const testCase of TITLE_CASES) {
  Deno.test(`NLI title guard: ${testCase.name}`, () => {
    assertEquals(
      nliEnglishMismatch(testCase.work, testCase.candidate),
      testCase.verdict === "differ",
    );
    assertEquals(nliVerdict(testCase.work, testCase.candidate), {
      verdict: testCase.verdict,
      rule: testCase.rule,
      score: nliVerdict(testCase.work, testCase.candidate).score,
    });
  });
}

const WORK: RematchWork = {
  id: "invented-work",
  hardcover_id: 700001,
  original_title: "Silver Orchard",
  original_authors: ["Mira Vale"],
};

function rematchHarness(
  nliOriginal: RunDeps["nliOriginal"],
  dictionary = true,
) {
  const lines: string[] = [];
  const deps: Partial<RunDeps> = {
    loadOperatorEnv: (() => ({})) as unknown as RunDeps["loadOperatorEnv"],
    openProdDb: (() =>
      Promise.resolve({ end: () => Promise.resolve() })) as unknown as RunDeps[
        "openProdDb"
      ],
    checkHardcoverBudget: () => Promise.resolve(true),
    hardcoverDailyRemaining: () => Promise.resolve(5000),
    loadWorks: () => Promise.resolve([WORK]),
    authorStore: () => memoryAuthorStore(),
    loadLinkedSimaniaIds: () => Promise.resolve(new Set()),
    loadEdition: () => Promise.resolve(null),
    siblingTitles: () => Promise.resolve([]),
    wikidataHebrewAuthors: () =>
      Promise.resolve(new Map([["Mira Vale", ["מירה וייל"]]])),
    wikidataOriginals: () => Promise.resolve(new Map()),
    nliOriginal,
    wiktionaryGlosses: () =>
      Promise.resolve(dictionary ? ["silver orchard"] : []),
    hebrewHint: () => Promise.resolve(null),
    searchBooks: () =>
      Promise.resolve([{
        id: 700002,
        title: "פרדס כסף",
        author: "מירה וייל",
      }]),
    hebrewAuthorBySound: () => Promise.resolve(null),
    fetchEditionDetails: () =>
      Promise.resolve({
        simania_id: 700002,
        title: "פרדס כסף",
        author: "מירה וייל",
      }),
    log: (line) => lines.push(line),
    error: () => {},
  };
  return { deps, lines };
}

const parsed = (lines: string[]) => lines.map((line) => JSON.parse(line));

Deno.test("dictionary proposal requires the exact NLI original and reuses the guard lookup", async () => {
  let calls = 0;
  const h = rematchHarness(() => {
    calls++;
    return Promise.resolve(calls % 2 === 1 ? null : { title: "Silver Orchard" });
  });

  assertEquals(await main([], h.deps), 0);
  assertEquals(parsed(h.lines)[0].proposal.via, "dictionary");
  assertEquals(calls, 2);
});

for (const [name, answer] of [
  ["different", { title: "Quartz Tidelands" }],
  ["missing", null],
] as const) {
  Deno.test(`dictionary proposal is unconfirmed when the NLI original is ${name}`, async () => {
    let calls = 0;
    const h = rematchHarness(() => {
      calls++;
      return Promise.resolve(calls % 2 === 1 ? null : answer);
    });

    assertEquals(await main([], h.deps), 0);
    const output = parsed(h.lines);
    assertEquals(output[0].skipped, "dictionary_unconfirmed");
    assertEquals(output.some((line) => line.proposal !== undefined), false);
    assertEquals(output.at(-1).skipped, { dictionary_unconfirmed: 1 });
    assert(calls >= 2, `expected at least 2 NLI lookups, got ${calls}`);
  });
}

Deno.test("dictionary NLI error is a provider failure", async () => {
  let calls = 0;
  const h = rematchHarness(() => {
    calls++;
    return calls === 1
      ? Promise.resolve(null)
      : Promise.reject(new Error("invented NLI outage"));
  });

  assertEquals(await main([], h.deps), 0);
  const output = parsed(h.lines);
  assertEquals(output[0].skipped, "provider_failure");
  assertEquals(output[0].failures[0].provider, "nli");
  assertEquals(output.some((line) => line.proposal !== undefined), false);
});

for (const [name, guardedTitle, expected] of [
  ["non-English", "El huerto de plata", "proposal"],
  ["numeral mismatch", "Silver Orchard 2", "nli_english_mismatch"],
] as const) {
  Deno.test(`author_books ${name} guard result`, async () => {
    let calls = 0;
    const h = rematchHarness(() => {
      calls++;
      const position = (calls - 1) % 3;
      if (position === 0) return Promise.resolve(null);
      if (position === 1) return Promise.resolve({ title: "Silver Orchard" });
      return Promise.resolve({ title: guardedTitle });
    }, false);

    assertEquals(await main([], h.deps), 0);
    const first = parsed(h.lines)[0];
    assertEquals(
      expected === "proposal" ? first.proposal?.via : first.skipped,
      expected === "proposal" ? "author_books" : expected,
    );
  });
}
