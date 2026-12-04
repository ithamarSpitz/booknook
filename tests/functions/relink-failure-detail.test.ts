import { assertEquals, assertRejects } from "jsr:@std/assert@1";
import { findCandidates } from "../../scripts/lib/rematch.ts";
import {
  buildRelinkPlan,
  type RelinkWork,
} from "../../scripts/lib/relink-plan.ts";
import { relinkHebrewHint } from "../../scripts/relink.ts";
import { wikidataHebrew } from "../../supabase/functions/_shared/bridges.ts";
import {
  type ProviderFailure,
  resolveMatch,
} from "../../supabase/functions/_shared/catalog.ts";
import {
  matchWork,
  type MatchWorkDeps,
  type RematchSearchDeps,
} from "../../supabase/functions/_shared/match/match-work.ts";
import type { EditionRow } from "../../supabase/functions/_shared/types.ts";
import { defaultHebrewHint } from "../../supabase/functions/recommendations/index.ts";
import { edition, FakeDb } from "./helpers/fake-db.ts";

const WORK: RelinkWork = {
  id: "invented-work",
  hardcover_id: 740001,
  original_title: "Lanterns Beyond Winter",
  original_authors: ["Mira Vale"],
  editions: [],
  match_state: null,
};

const BOOK = {
  id: WORK.hardcover_id,
  title: WORK.original_title,
  cached_contributors: [{ author: { name: WORK.original_authors![0] } }],
};

function searchDeps(
  hebrewHint: RematchSearchDeps["hebrewHint"],
): RematchSearchDeps {
  return {
    hebrewHint,
    matchHebrewBook: () => Promise.resolve(null),
    hebrewNames: () => Promise.resolve([]),
    searchBooks: () => Promise.resolve([]),
    originals: () => Promise.resolve([]),
    linkedSimaniaIds: new Set(),
  };
}

function runMatch(search: RematchSearchDeps, failures: ProviderFailure[] = []) {
  const unused = () => Promise.reject(new Error("unused dependency"));
  return matchWork({
    work: WORK,
    failures,
    failureCapture: "matcher",
    search,
    findCandidates,
    confirmCandidate: unused,
    loadEdition: unused,
    fetchEdition: unused,
    loadLinkedWork: unused,
    knownHebrewNames: unused,
    resolveMatch: unused,
    pickByDictionary: unused,
    wiktionaryGlosses: unused,
    nliOriginal: unused,
    measure: {
      searchBooks: unused,
      nliOriginal: unused,
      wikidataOriginal: unused,
    },
  } as unknown as MatchWorkDeps);
}

Deno.test("candidate-search failure is retained in provider_failure skip evidence", async () => {
  const result = await buildRelinkPlan([WORK], {
    matcherVersion: 8,
    runId: "invented-run",
    now: new Date("2031-01-01T00:00:00Z"),
    incremental: false,
    minHardcover: 1500,
    sleep: () => Promise.resolve(),
    match: () =>
      runMatch(
        searchDeps(() =>
          Promise.reject(
            new Error("www.wikidata.org returned " + "x".repeat(240)),
          )
        ),
      ),
    audit: () => Promise.resolve({ reasons: [] }),
  });
  assertEquals(result.skips[0].reason, "provider_failure");
  const evidence = result.skips[0].evidence as {
    failures: ProviderFailure[];
  };
  assertEquals(evidence.failures[0].provider, "wikidata");
  assertEquals(evidence.failures[0].error.length, 200);
});

Deno.test("relink Hardcover hint failure is provider_failure, not no_candidate", async () => {
  const failures: ProviderFailure[] = [];
  const result = await runMatch(
    searchDeps(() =>
      relinkHebrewHint(BOOK, failures, {
        wikidataHebrewLookup: () => Promise.resolve(null),
        nliHebrew: () => Promise.resolve(null),
        hardcoverHebrewEdition: () =>
          Promise.reject(new Error("edition unavailable")),
      })
    ),
    failures,
  );
  assertEquals(result.skipped, "provider_failure");
  assertEquals(result.failures, [{
    provider: "hardcover",
    error: "edition unavailable",
  }]);
});

Deno.test("same error text from different failure paths retains both providers", async () => {
  const failures: ProviderFailure[] = [];
  const search = searchDeps(() =>
    relinkHebrewHint(BOOK, failures, {
      wikidataHebrewLookup: () => Promise.resolve(null),
      nliHebrew: () => Promise.resolve(null),
      hardcoverHebrewEdition: () => Promise.reject(new Error("fetch failed")),
    })
  );
  search.hebrewNames = () => Promise.resolve(["אבג"]);
  search.searchBooks = () => Promise.reject(new Error("fetch failed"));
  const result = await runMatch(search, failures);
  assertEquals(result.skipped, "provider_failure");
  assertEquals(result.failures, [
    { provider: "hardcover", error: "fetch failed" },
    { provider: "search", error: "fetch failed" },
  ]);
});

Deno.test("shared matcher does not duplicate failures recorded by its caller", async () => {
  const failures: ProviderFailure[] = [];
  const error = new Error("invented provider outage");
  const result = await matchWork({
    work: WORK,
    failures,
    search: searchDeps(() => Promise.resolve(null)),
    findCandidates,
    confirmCandidate: () => Promise.reject(new Error("unused dependency")),
    loadEdition: () => Promise.reject(new Error("unused dependency")),
    fetchEdition: () => Promise.reject(new Error("unused dependency")),
    loadLinkedWork: () => Promise.reject(new Error("unused dependency")),
    knownHebrewNames: () => Promise.reject(new Error("unused dependency")),
    resolveMatch: () => Promise.reject(new Error("unused dependency")),
    pickByDictionary: () => Promise.reject(new Error("unused dependency")),
    wiktionaryGlosses: () => Promise.reject(new Error("unused dependency")),
    nliOriginal: () => Promise.reject(new Error("unused dependency")),
    measure: {
      hebrewNames: () => Promise.resolve(["אבג"]),
      searchBooks: () => {
        failures.push({ provider: "simania", error: error.message });
        return Promise.reject(error);
      },
      nliOriginal: () => Promise.resolve(null),
      wikidataOriginal: () => Promise.resolve(null),
    },
  });
  assertEquals(result.skipped, "provider_failure");
  assertEquals(result.failures, [{
    provider: "simania",
    error: "invented provider outage",
  }]);
});

Deno.test("caller mode keeps pre-S78 failure capture and skip semantics", async () => {
  const callerFailure: ProviderFailure = {
    provider: "simania",
    error: "caller-recorded outage",
  };
  const failures = [callerFailure];
  const calls: string[] = [];
  // Each error short-circuits the measure path; advance the failure point
  // across calls so all three providers actually throw.
  for (const failing of ["search", "nli", "page", null]) {
    calls.length = 0;
    const result = await matchWork({
      work: WORK,
      failures,
      search: searchDeps(() => Promise.resolve(null)),
      findCandidates: () =>
        Promise.resolve({
          candidates: [],
          authorBooks: [],
          failed: false,
          failure: { provider: "search", error: "matcher-only detail" },
        }),
      confirmCandidate: () => Promise.reject(new Error("unused dependency")),
      loadEdition: () => Promise.reject(new Error("unused dependency")),
      fetchEdition: () => Promise.reject(new Error("unused dependency")),
      loadLinkedWork: () => Promise.reject(new Error("unused dependency")),
      knownHebrewNames: () => Promise.reject(new Error("unused dependency")),
      resolveMatch: () => Promise.reject(new Error("unused dependency")),
      pickByDictionary: () => Promise.reject(new Error("unused dependency")),
      wiktionaryGlosses: () => Promise.reject(new Error("unused dependency")),
      nliOriginal: () => Promise.reject(new Error("unused dependency")),
      measure: {
        hebrewNames: () => Promise.resolve(["אבג"]),
        searchBooks: async () => {
          calls.push("search");
          if (failing === "search") throw new Error("raw search outage");
          return [{ id: 740003, title: "אגדת האור", author: "אבג" }];
        },
        nliOriginal: async () => {
          calls.push("nli");
          if (failing === "nli") throw new Error("raw NLI outage");
          return null;
        },
        wikidataOriginal: () => Promise.resolve(null),
        pageOriginal: async () => {
          calls.push("page");
          if (failing === "page") throw new Error("raw page outage");
          return null;
        },
      },
    });
    assertEquals(
      calls,
      failing === "search"
        ? ["search"]
        : failing === "nli"
        ? ["search", "nli"]
        : ["search", "nli", "page"],
    );
    assertEquals(result.skipped, failing ? "provider_failure" : "no_candidate");
    assertEquals(result.proposal, null);
    assertEquals(result.failures, [callerFailure]);
  }
});

Deno.test("rematch-cached-shaped caller wrappers remain the only failure recorders", async () => {
  const failures: ProviderFailure[] = [];
  const rememberFailure = (
    provider: ProviderFailure["provider"],
    error: Error,
  ) => {
    failures.push({ provider, error: error.message });
  };
  const callerCapture = async <T>(
    provider: ProviderFailure["provider"],
    operation: () => Promise<T>,
  ): Promise<T> => {
    try {
      return await operation();
    } catch (error) {
      rememberFailure(provider, error as Error);
      throw error;
    }
  };
  const calls: string[] = [];
  const expected: ProviderFailure[] = [];
  // Keep caller-recorded failures present when the uncaught page error occurs.
  for (const failing of ["search", "nli", "page"]) {
    calls.length = 0;
    const result = await matchWork({
      work: WORK,
      failures,
      search: searchDeps(() => Promise.resolve(null)),
      findCandidates: () =>
        Promise.resolve({ candidates: [], authorBooks: [], failed: false }),
      confirmCandidate: () => Promise.reject(new Error("unused dependency")),
      loadEdition: () => Promise.reject(new Error("unused dependency")),
      fetchEdition: () => Promise.reject(new Error("unused dependency")),
      loadLinkedWork: () => Promise.reject(new Error("unused dependency")),
      knownHebrewNames: () => Promise.reject(new Error("unused dependency")),
      resolveMatch: () => Promise.reject(new Error("unused dependency")),
      pickByDictionary: () => Promise.reject(new Error("unused dependency")),
      wiktionaryGlosses: () => Promise.reject(new Error("unused dependency")),
      nliOriginal: () => Promise.reject(new Error("unused dependency")),
      measure: {
        hebrewNames: () => Promise.resolve(["אבג"]),
        searchBooks: () =>
          callerCapture("simania", async () => {
            calls.push("search");
            if (failing === "search") throw new Error("caller search outage");
            return [{ id: 740003, title: "אגדת האור", author: "אבג" }];
          }),
        nliOriginal: () =>
          callerCapture("nli", async () => {
            calls.push("nli");
            if (failing === "nli") throw new Error("caller NLI outage");
            return null;
          }),
        wikidataOriginal: () =>
          callerCapture("wikidata", () => Promise.resolve(null)),
        pageOriginal: async () => {
          calls.push("page");
          throw new Error("raw page outage");
        },
      },
    });
    if (failing === "search") {
      expected.push({ provider: "simania", error: "caller search outage" });
    } else if (failing === "nli") {
      expected.push({ provider: "nli", error: "caller NLI outage" });
    }
    assertEquals(
      calls,
      failing === "search"
        ? ["search"]
        : failing === "nli"
        ? ["search", "nli"]
        : ["search", "nli", "page"],
    );
    assertEquals(result.skipped, "provider_failure");
    assertEquals(result.proposal, null);
    assertEquals(result.failures, expected);
  }
});

Deno.test("relink Wikidata hint failure is provider_failure", async () => {
  const result = await runMatch(searchDeps(() =>
    relinkHebrewHint(BOOK, [], {
      wikidataHebrewLookup: () =>
        Promise.reject(new Error("www.wikidata.org returned 503")),
      nliHebrew: () => Promise.resolve(null),
      hardcoverHebrewEdition: () => Promise.resolve(null),
    })
  ));
  assertEquals(result.skipped, "provider_failure");
  assertEquals(result.failures[0].provider, "wikidata");
});

Deno.test("catalog resolve failure uses the provider in the error", async () => {
  const row = edition({
    simania_id: 740002,
    title: "פנסי החורף",
    author: "מירה וייל",
  }) as EditionRow;
  const result = await resolveMatch(new FakeDb({ editions: [row] }), row, {
    wikidataOriginal: () => Promise.resolve(null),
    nliOriginal: () => Promise.resolve(null),
    wikidataEnglishAuthor: () => Promise.resolve(null),
    findHardcoverBook: () =>
      Promise.reject(new Error("www.wikidata.org returned 502")),
  });
  assertEquals(
    result.failures?.some((failure) => failure.provider === "hardcover"),
    false,
  );
  assertEquals(result.failures?.[0].provider, "wikidata");
});

Deno.test("catalog labels a Hardcover client HTTP failure as hardcover", async () => {
  const row = edition({
    simania_id: 740004,
    title: "מגדל הערפל",
    author: "נועם ברק",
  }) as EditionRow;
  const result = await resolveMatch(new FakeDb({ editions: [row] }), row, {
    wikidataOriginal: () => Promise.resolve(null),
    nliOriginal: () => Promise.resolve(null),
    wikidataEnglishAuthor: () => Promise.resolve(null),
    findHardcoverBook: () =>
      Promise.reject(new Error("Hardcover returned HTTP 503.")),
  });
  assertEquals(result.failures?.[0].provider, "hardcover");
});

Deno.test("recommendations hint bridges keep null-on-failure behavior", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch =
    (() => Promise.reject(new Error("offline"))) as typeof fetch;
  try {
    assertEquals(await wikidataHebrew(BOOK.title), null);
  } finally {
    globalThis.fetch = originalFetch;
  }
  assertEquals(
    await defaultHebrewHint(BOOK, {
      wikidataHebrew: () => Promise.resolve(null),
      nliHebrew: () => Promise.resolve(null),
      hardcoverHebrewEdition: () => Promise.reject(new Error("offline")),
    }),
    null,
  );
  await assertRejects(() =>
    relinkHebrewHint(BOOK, [], {
      wikidataHebrewLookup: () => Promise.reject(new Error("strict failure")),
      nliHebrew: () => Promise.resolve(null),
      hardcoverHebrewEdition: () => Promise.resolve(null),
    })
  );
});
