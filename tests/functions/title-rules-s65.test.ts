import { assertEquals } from "jsr:@std/assert@1";
import { titleBlock, titleVerdict } from "../../scripts/lib/title-rules.ts";

Deno.test("shared_prefix language gate: one non-ASCII Latin remainder", () => {
  const work = "Kora Mira Was Here";
  const candidate = "Kora Mira var här";
  assertEquals(titleBlock(work, candidate), null);
  assertEquals(titleVerdict(work, candidate).verdict, "unknown");
  assertEquals(titleVerdict(work, candidate).rule, "not_english");
});

Deno.test("shared_prefix stays when both remainders are ASCII", () => {
  const work = "Plex Qorn Rising";
  const candidate = "Plex Qorn Falling";
  assertEquals(titleBlock(work, candidate), "shared_prefix");
});

Deno.test("shared_prefix stays when both remainders carry diacritics", () => {
  const work = "Plex Qorn brûlé";
  const candidate = "Plex Qorn grillé";
  assertEquals(titleBlock(work, candidate), "shared_prefix");
});

Deno.test("shared_suffix language gate: one non-ASCII Latin head", () => {
  const work = "Was Here Kora Mira";
  const candidate = "var här Kora Mira";
  assertEquals(titleBlock(work, candidate), null);
  assertEquals(titleVerdict(work, candidate).verdict, "unknown");
});

Deno.test("shared_suffix stays when both heads are ASCII", () => {
  const work = "Rising Plex Qorn";
  const candidate = "Falling Plex Qorn";
  assertEquals(titleBlock(work, candidate), "shared_suffix");
});

Deno.test("shared_suffix stays when both heads carry diacritics", () => {
  const work = "brûlé Plex Qorn";
  const candidate = "grillé Plex Qorn";
  assertEquals(titleBlock(work, candidate), "shared_suffix");
});