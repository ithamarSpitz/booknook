import { assertEquals } from "jsr:@std/assert@1";
import {
  sameOrSubtitle,
  titleVerdict,
} from "../../scripts/lib/title-rules.ts";

Deno.test("a question followed by subtitle words agrees in both directions", () => {
  const long = "Where Is the Lantern? A Tale of Fog";
  const short = "Where Is the Lantern?";

  assertEquals(sameOrSubtitle(long, short), "subtitle_only");
  assertEquals(sameOrSubtitle(short, long), "subtitle_only");
  assertEquals(titleVerdict(long, short).rule, "subtitle_only");
  assertEquals(titleVerdict(short, long).rule, "subtitle_only");
});

Deno.test("an exclamation followed by subtitle words agrees", () => {
  assertEquals(
    titleVerdict("Raise the Banner! A Song of Qelvarin", "Raise the Banner!"),
    { verdict: "agree", rule: "subtitle_only", score: 1 },
  );
});

Deno.test("the leftmost boundary wins when a colon follows a question", () => {
  assertEquals(
    sameOrSubtitle(
      "Where Is the Lantern? A Qelvarin Tale: Fog",
      "Where Is the Lantern?",
    ),
    "subtitle_only",
  );
});

Deno.test("an identical question remains exact", () => {
  assertEquals(titleVerdict("Where Is the Lantern?", "Where Is the Lantern?"), {
    verdict: "agree",
    rule: "exact",
    score: 1,
  });
});

Deno.test("a different question does not become subtitle-only", () => {
  const verdict = titleVerdict(
    "Where Is the Lantern? A Tale of Fog",
    "Why Is the Harbor?",
  );
  assertEquals(verdict.verdict, "differ");
  assertEquals(verdict.rule, "dissimilar");
});

Deno.test("terminal punctuation does not create a subtitle boundary", () => {
  assertEquals(titleVerdict("Where Is the Lantern?!", "Where Is the Lantern?"), {
    verdict: "agree",
    rule: "exact",
    score: 1,
  });
  assertEquals(titleVerdict("Lantern?", "Lantern"), {
    verdict: "agree",
    rule: "exact",
    score: 1,
  });
});

Deno.test("a question followed by a non-letter does not create a boundary", () => {
  assertEquals(
    sameOrSubtitle("Where Is the Lantern? 2 Winters", "Where Is the Lantern?"),
    null,
  );
  assertEquals(
    titleVerdict("Where Is the Lantern? 2 Winters", "Where Is the Lantern?")
      .rule,
    "numeral",
  );
});

Deno.test("non-plain question tails do not become subtitles", () => {
  assertEquals(
    sameOrSubtitle(
      "Where Is the Lantern? The Art of the Lantern",
      "Where Is the Lantern?",
    ),
    null,
  );
  assertEquals(
    titleVerdict(
      "Where Is the Lantern? The Art of the Lantern",
      "Where Is the Lantern?",
    ).rule,
    "companion",
  );

  assertEquals(
    sameOrSubtitle(
      "Where Is the Lantern? After 2 Winters",
      "Where Is the Lantern?",
    ),
    null,
  );
  assertEquals(
    titleVerdict(
      "Where Is the Lantern? After 2 Winters",
      "Where Is the Lantern?",
    ).rule,
    "numeral",
  );
});
