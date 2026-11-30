// Matcher version (S54): a short hash of the matcher's own source files.

import { repoRootFrom } from "./run-dirs.ts";

const FIXED = ["scripts/rematch-cached.ts", "scripts/measure-links.ts"];
const DIRS = ["scripts/lib", "supabase/functions/_shared"];

export function matcherVersion(
  readFile: (path: string) => string = (path) => Deno.readTextFileSync(path),
  listDir: (path: string) => string[] = (path) =>
    [...Deno.readDirSync(path)].filter((e) => e.isFile).map((e) => e.name),
  root: string = repoRootFrom(import.meta.url),
): string {
  const paths = new Set(FIXED);
  for (const dir of DIRS) {
    for (const name of listDir(`${root}/${dir}`)) {
      if (name.endsWith(".ts")) paths.add(`${dir}/${name}`);
    }
  }
  const encoder = new TextEncoder();
  const parts: Uint8Array[] = [];
  for (const path of [...paths].sort()) {
    const text = readFile(`${root}/${path}`).replace(/\r\n/g, "\n");
    parts.push(encoder.encode(`${path}\n${text}\n`));
  }
  const all = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const part of parts) {
    all.set(part, at);
    at += part.length;
  }
  return sha256Hex(all).slice(0, 12);
}

// SHA-256 is sync-only in node:crypto; Deno ships it.
import { createHash } from "node:crypto";
function sha256Hex(data: Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}
