import { assertEquals } from "jsr:@std/assert@1";
import {
  sameOrSubtitle,
  titleVerdict,
} from "../../scripts/lib/title-rules.ts";

const CASES = [
  {
    name: "question followed by added works",
    work: "Where Is the Beacon? with Silver Orchard and Hidden Meadow",
    candidate: "Where Is the Beacon?",
    same: null,
    verdict: "differ",
    rule: "omnibus",
  },
  {
    name: "question followed by plain words",
    work: "Where Is the Beacon? Quiet Signal Words",
    candidate: "Where Is the Beacon?",
    same: "subtitle_only",
    verdict: "agree",
    rule: "subtitle_only",
  },
  {
    name: "plus followed by an added work",
    work: "Silver Orchard: plus Hidden Meadow",
    candidate: "Silver Orchard",
    same: null,
    verdict: "unknown",
    rule: "not_english",
  },
  {
    name: "ampersand keeps the existing split verdict",
    work: "Silver Orchard & Hidden Meadow",
    candidate: "Silver Orchard",
    same: null,
    verdict: "differ",
    rule: "omnibus",
  },
  {
    name: "and other remains a subtitle after a colon",
    work: "Silver Orchard: And Other Quiet Thoughts",
    candidate: "Silver Orchard",
    same: "subtitle_only",
    verdict: "agree",
    rule: "subtitle_only",
  },
  {
    name: "and other plural remains a subtitle after a comma",
    work: "Silver Orchard, and Other Moons",
    candidate: "Silver Orchard",
    same: "subtitle_only",
    verdict: "agree",
    rule: "subtitle_only",
  },
] as const;

for (const testCase of CASES) {
  Deno.test(`added-work title tail: ${testCase.name}`, () => {
    assertEquals(
      sameOrSubtitle(testCase.work, testCase.candidate),
      testCase.same,
    );
    const got = titleVerdict(testCase.work, testCase.candidate);
    assertEquals(got.verdict, testCase.verdict);
    assertEquals(got.rule, testCase.rule);
  });
}
