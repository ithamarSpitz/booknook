import {
  assert,
  assertEquals,
  assertFalse,
  assertRejects,
  assertThrows,
} from "jsr:@std/assert@1";
import { ProviderError } from "../../supabase/functions/_shared/bridges.ts";
import { nameSoundScore } from "../../supabase/functions/_shared/names.ts";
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

function field(tag: string, values: Array<[string, string]>): string {
  return `<marc:datafield tag="${tag}">${
    values.map(([code, value]) =>
      `<marc:subfield code="${code}">${value}</marc:subfield>`
    ).join("")
  }</marc:datafield>`;
}

function record(contents: string): string {
  return `<zs:record><zs:recordData><marc:record>${contents}</marc:record></zs:recordData></zs:record>`;
}

function response(records: number, rows = ""): string {
  return `<zs:searchRetrieveResponse xmlns:zs="urn:srw" xmlns:marc="urn:marc"><zs:numberOfRecords>${records}</zs:numberOfRecords><zs:records>${rows}</zs:records></zs:searchRetrieveResponse>`;
}

function translatedHeading(name: string, language = "heb"): string {
  return record(
    field("041", [["h", "eng"]]) + field("100", [["a", name], ["9", language]]),
  );
}

Deno.test("NLI author query strips punctuation and requires Hebrew records", () => {
  assertEquals(
    nliAuthorQuery("  Zarina, (Velmor)!  "),
    'alma.creator all "Zarina Velmor" AND alma.language==heb',
  );
  assertEquals(nliAuthorQuery("?!"), "");
});

Deno.test("NLI author parser keeps only Hebrew 100 headings on translations", () => {
  const xml = response(
    5,
    translatedHeading("ולמור, זרינה, 1981-") +
      translatedHeading("קלור, טבין.", "lat") +
      record(field("100", [["a", "נורבן, סליה"], ["9", "heb"]])) +
      record(
        field("041", [["h", "fre"]]) +
          field("700", [["a", "פלדון, מירה"], ["9", "heb"]]),
      ) +
      translatedHeading("סרניק"),
  );
  assertEquals(parseNliAuthorRecords(xml), {
    records: 5,
    headings: ["זרינה ולמור", "סרניק"],
  });
});

Deno.test("NLI author parser handles an empty result and rejects invalid SRU answers", () => {
  assertEquals(parseNliAuthorRecords(response(0)), {
    records: 0,
    headings: [],
  });
  assertThrows(
    () =>
      parseNliAuthorRecords(
        "<searchRetrieveResponse><diagnostics/></searchRetrieveResponse>",
      ),
    Error,
    "diagnostics",
  );
  assertThrows(
    () => parseNliAuthorRecords("<searchRetrieveResponse/>"),
    Error,
    "numberOfRecords",
  );
});

Deno.test("author skeleton folds documented spelling disagreements", () => {
  const pairs = [
    ["מירה קיילן", "מירה קילן"],
    ["לורה וולדן", "לורה ולדן"],
    ["טבין דאיר", "טבין דיאר"],
    ["נור פלדך", "נור פלדכ"],
    ["סָלִיה נוֹרְבֵן", "סליה נורבן"],
    ["זרינה אביה ולמור", "זרינה ולמור"],
    ["לורה בן-פלד", "לורה בן פלד"],
    ["מאירה קואלור", "מירה קולור"],
  ];
  for (const [left, right] of pairs) {
    assert(sameAuthorSkeleton(left, right), `${left} / ${right}`);
  }
  assert(sameAuthorSkeleton("ולמור זרינה", "זרינה ולמור"));
  assertFalse(sameAuthorSkeleton("זרינה ולמור", "זרינה פלדון"));
  assertEquals(skeletonWords("סָלִיה-פלדך"), ["סלה", "פלדכ"]);
});

Deno.test("spelling variants have stable two-pass closure, cap, and no duplicates", () => {
  const variants = spellingVariants("דאיין");
  assertEquals(variants.slice(0, 4), ["דאיין", "דאין", "דיאין", "דיאן"]);
  assertEquals(new Set(variants).size, variants.length);
  assertEquals(spellingVariants("דאיין ווילה", 3), [
    "דאיין ווילה",
    "דאין ווילה",
    "דיאין ווילה",
  ]);
  assertEquals(spellingVariants("דאיין", 0), []);
});

Deno.test("NLI derivation accepts a single record and a three-of-four majority", () => {
  const single = deriveNliNames("Zarina Velmor", {
    records: 1,
    headings: ["זרינה ולמור"],
  });
  assertEquals(single[0], "זרינה ולמור");
  const majority = deriveNliNames("Tavin Quelor", {
    records: 4,
    headings: ["טבין קלור", "טבין קלור", "טבין קולור", "טבין קלור"],
  });
  assertEquals(majority[0], "טבין קלור");
});

Deno.test("NLI derivation rejects weak majorities and missing or short headings", () => {
  assertEquals(
    deriveNliNames("Tavin Quelor", {
      records: 4,
      headings: ["טבין קלור", "טבין קלור", "טבין קולור", "טבין קולור"],
    }),
    [],
  );
  assertEquals(
    deriveNliNames("Tavin Quelor", { records: 1, headings: ["טבין"] }),
    [],
  );
  assertEquals(
    deriveNliNames("Zarina Velmor", { records: 3, headings: [] }),
    [],
  );
});

Deno.test("NLI derivation accepts a sound-compatible mononym", () => {
  assertEquals(
    deriveNliNames("Mavira", { records: 1, headings: ["מבירה"] })[0],
    "מבירה",
  );
});

Deno.test("NLI sound guard rejects a token collision", () => {
  assertFalse(soundAgrees("שקט ברזל", "Zarina Velmor"));
  assertEquals(
    deriveNliNames("Zarina Velmor", { records: 1, headings: ["שקט ברזל"] }),
    [],
  );
});

Deno.test("NLI sound guard accepts a 0.4-0.6 score with a surname spelling", () => {
  const heading = "גרום נורבן";
  const english = "Celia Norven";
  const score = nameSoundScore(heading, [english]);
  assert(score >= 0.4 && score < 0.6);
  assert(soundAgrees(heading, english));
  assertEquals(
    deriveNliNames(english, { records: 1, headings: [heading] })[0],
    heading,
  );
});

Deno.test("NLI author name guard rejects initials and suffixes", () => {
  assertFalse(nameGuardOk("J. Quelor"));
  assertFalse(nameGuardOk("J.K. Quelor"));
  assertFalse(nameGuardOk("Tavin Quelor Jr."));
  assertFalse(nameGuardOk("Tavin Quelor III"));
  assert(nameGuardOk("Tavin Quelor"));
});

Deno.test("fetchNliAuthor sends the specified SRU request", async () => {
  let calledUrl = "";
  let calledInit: RequestInit | undefined;
  const fakeFetch = ((input: string | URL | Request, init?: RequestInit) => {
    calledUrl = String(input);
    calledInit = init;
    return Promise.resolve(
      new Response(response(1, translatedHeading("ולמור, זרינה"))),
    );
  }) as typeof fetch;

  assertEquals(await fetchNliAuthor("Zarina Velmor", fakeFetch), {
    records: 1,
    names: spellingVariants("זרינה ולמור"),
  });
  const url = new URL(calledUrl);
  assertEquals(
    url.origin + url.pathname,
    "https://nli.alma.exlibrisgroup.com/view/sru/972NNL_INST",
  );
  assertEquals(url.searchParams.get("version"), "1.2");
  assertEquals(url.searchParams.get("operation"), "searchRetrieve");
  assertEquals(url.searchParams.get("query"), nliAuthorQuery("Zarina Velmor"));
  assertEquals(url.searchParams.get("maximumRecords"), "50");
  assertEquals(url.searchParams.get("recordSchema"), "marcxml");
  assertEquals(calledInit?.method, "GET");
  assertEquals(
    new Headers(calledInit?.headers).get("Accept"),
    "application/xml,text/xml",
  );
});

Deno.test("fetchNliAuthor rejects provider failures and skips empty names", async () => {
  const unavailable =
    (() => Promise.resolve(new Response("", { status: 503 }))) as typeof fetch;
  await assertRejects(
    () => fetchNliAuthor("Tavin Quelor", unavailable),
    ProviderError,
  );

  let calls = 0;
  const counting = (() => {
    calls++;
    return Promise.resolve(new Response(""));
  }) as typeof fetch;
  assertEquals(await fetchNliAuthor("?!", counting), { records: 0, names: [] });
  assertEquals(calls, 0);
});
