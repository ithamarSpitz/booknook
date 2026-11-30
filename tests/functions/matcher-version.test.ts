import { assertEquals, assertNotEquals } from "jsr:@std/assert@1";
import { matcherVersion } from "../../scripts/lib/matcher-version.ts";

const files = (): Record<string, string> => ({
  "/r/scripts/rematch-cached.ts": "a\nb\n",
  "/r/scripts/measure-links.ts": "m\n",
  "/r/scripts/lib/z.ts": "z\n",
  "/r/scripts/lib/a.ts": "a\n",
  "/r/supabase/functions/_shared/s.ts": "s\n",
});
const dirs: Record<string, string[]> = {
  "/r/scripts/lib": ["z.ts", "a.ts", "notes.md"],
  "/r/supabase/functions/_shared": ["s.ts"],
};
const version = (f: Record<string, string>, order = dirs) =>
  matcherVersion((p) => f[p], (d) => order[d], "/r");

Deno.test("CRLF and LF give the same version", () => {
  const crlf = Object.fromEntries(
    Object.entries(files()).map(([k, v]) => [k, v.replace(/\n/g, "\r\n")]),
  );
  assertEquals(version(crlf), version(files()));
  assertEquals(version(files()).length, 12);
});

Deno.test("changing any listed file changes the version", () => {
  const base = version(files());
  for (const path of Object.keys(files())) {
    const f = files();
    f[path] += "x";
    assertNotEquals(version(f), base, path);
  }
});

Deno.test("files are taken in sorted order", () => {
  assertEquals(
    version(files(), {
      "/r/scripts/lib": ["a.ts", "z.ts"],
      "/r/supabase/functions/_shared": ["s.ts"],
    }),
    version(files()),
  );
});
