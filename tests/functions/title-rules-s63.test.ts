import { assertEquals, assertNotEquals } from "jsr:@std/assert@1";
import {
  sameOrSubtitle,
  titleBlock,
  titleNumbers,
  titleVerdict,
} from "../../scripts/lib/title-rules.ts";

Deno.test("S63 adaptation formats and ordinary format tails", () => {
  for (const tail of ["Graphic Novel", "Manga", "Comic"]) {
    assertEquals(
      titleBlock("Copper Atlas", `Copper Atlas ${tail}`),
      "extension",
    );
    assertEquals(
      titleVerdict("Copper Atlas", `Copper Atlas ${tail}`).verdict,
      "differ",
    );
  }
  for (const tail of ["Illustrated Edition", "A Novel", "Unabridged"]) {
    assertEquals(titleBlock("Copper Atlas", `Copper Atlas ${tail}`), null);
  }
});

Deno.test("S63 separated adaptation markers block in both directions", () => {
  for (
    const [work, candidate] of [
      ["Copper Atlas: The Graphic Novel", "Copper Atlas"],
      ["Copper Atlas", "Copper Atlas: The Graphic Novel"],
    ]
  ) {
    assertEquals(titleBlock(work, candidate), "adaptation");
    assertEquals(titleVerdict(work, candidate), {
      verdict: "differ",
      rule: "adaptation",
      score: 0,
    });
  }
  assertNotEquals(
    titleBlock("Copper Atlas: The Graphic Novel", "Copper Atlas Graphic Novel"),
    "adaptation",
  );
});

Deno.test("S63 descriptor companion subtitles agree", () => {
  for (
    const title of [
      "Copper Atlas: A Natural History of Silver Orchards",
      "Copper Atlas: An Oral History of Silver Orchards",
    ]
  ) {
    assertEquals(titleVerdict(title, "Copper Atlas").verdict, "agree");
    assertEquals(sameOrSubtitle(title, "Copper Atlas"), "subtitle_only");
  }
});

Deno.test("S63 true companion shapes remain blocked", () => {
  for (
    const [work, candidate] of [
      ["Copper Atlas: The History of Silver Orchards", "Copper Atlas"],
      ["Copper Atlas: The Making of Copper Atlas", "Copper Atlas"],
      ["Ivory Beacon: The History of Copper Atlas, Part One", "Copper Atlas"],
    ]
  ) {
    assertEquals(titleBlock(work, candidate), "companion");
  }
});

Deno.test("S63 subtitle conjunction is not an omnibus, main conjunction is", () => {
  assertNotEquals(
    titleBlock(
      "Copper Atlas: Silver Orchard and the Road to Ivory Beacon",
      "Copper Atlas",
    ),
    "omnibus",
  );
  assertEquals(
    titleBlock(
      "Copper Atlas: Silver and Orchard Part Two",
      "Copper Atlas",
    ),
    null,
  );
  assertEquals(
    titleBlock("Silver Orchard and Ivory Beacon", "Silver Orchard"),
    "omnibus",
  );
});

Deno.test("S63 shared-prefix spelling variants are exempt", () => {
  for (
    const [work, candidate] of [
      ["Copper Atlas Hornet's Rising", "Copper Atlas Hornets' Rising"],
      ["Copper Atlas Maren Rising", "Copper Atlas Marn Rising"],
      ["Copper Atlas Fale Rising", "Copper Atlas Flae Rising"],
    ]
  ) {
    assertNotEquals(titleBlock(work, candidate), "shared_prefix");
  }
  assertEquals(
    titleBlock("Copper Atlas Rising", "Copper Atlas Falling"),
    "shared_prefix",
  );
});

Deno.test("S63 numeral token readings", () => {
  assertEquals(titleNumbers("Copper Th1rt3en Atlas"), []);
  assertEquals(titleNumbers("Copper Atlas 21st"), [21]);
});

Deno.test("S63 series-position numeral before a subtitle", () => {
  for (
    const [long, short] of [
      ["Copper Cycle III: Silver Orchard", "Silver Orchard"],
      ["Silver Orchard", "Copper Cycle III: Silver Orchard"],
    ]
  ) {
    assertEquals(titleBlock(long, short), null);
    assertEquals(sameOrSubtitle(long, short), "subtitle_only");
    assertEquals(titleVerdict(long, short).verdict, "agree");
  }
  assertEquals(
    titleBlock(
      "Copper Cycle III: Silver Orchard",
      "Copper Cycle IV: Silver Orchard",
    ),
    "numeral",
  );
  assertEquals(titleBlock("Copper Cycle III", "Copper Cycle"), "numeral");
});
