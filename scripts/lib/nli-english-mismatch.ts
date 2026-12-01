import { titleVerdict } from "./title-rules.ts";

export function nliVerdict(workTitle: string, nliTitle: string) {
  return titleVerdict(workTitle, nliTitle);
}

export function nliEnglishMismatch(
  workTitle: string,
  nliTitle: string,
): boolean {
  return nliVerdict(workTitle, nliTitle).verdict === "differ";
}
