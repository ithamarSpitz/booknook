import { hardcoverBooks } from "../supabase/functions/_shared/hardcover.ts";
import { FakeDb } from "../tests/functions/helpers/fake-db.ts";
import { localizeChain } from "./lib/localize-chain.ts";
import { loadVerifyCases } from "./lib/verify-cases.ts";

type LocCase = {
  hardcoverId: number;
  label: string;
  expectedSimania: number | null;
  seed: string | null;
};

type LocData = {
  cases: LocCase[];
  seeds: Record<string, Record<string, Record<string, unknown>[]>>;
};

let seeds: LocData["seeds"] = {};

function parseEnvValue(raw: string): string {
  const value = raw.trim();
  if (
    value.length >= 2 &&
    ((value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'")))
  ) {
    return value.slice(1, -1);
  }
  return value;
}

function loadHardcoverApiKey(): void {
  if (Deno.env.get("HARDCOVER_API_KEY")?.trim()) return;

  const envFile = Deno.env.get("BOOKNOOK_ENV_FILE")?.trim();
  if (!envFile) {
    console.error(
      "HARDCOVER_API_KEY is missing. Set it in the environment or BOOKNOOK_ENV_FILE to a file that contains it.",
    );
    Deno.exit(1);
  }

  let text: string;
  try {
    text = Deno.readTextFileSync(envFile);
  } catch {
    console.error(
      "HARDCOVER_API_KEY is missing. Set it in the environment or BOOKNOOK_ENV_FILE to a file that contains it.",
    );
    Deno.exit(1);
  }

  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq < 1) continue;
    const name = trimmed.slice(0, eq).trim();
    if (name !== "HARDCOVER_API_KEY") continue;
    const value = parseEnvValue(trimmed.slice(eq + 1));
    if (!value) break;
    Deno.env.set("HARDCOVER_API_KEY", value);
    return;
  }

  console.error(
    "HARDCOVER_API_KEY is missing. Set it in the environment or BOOKNOOK_ENV_FILE to a file that contains it.",
  );
  Deno.exit(1);
}

function hasPendingEdition(db: FakeDb): boolean {
  return (db.tables.editions ?? []).some((row) =>
    row.resolve_status === "pending"
  );
}

function formatLine(
  pass: boolean,
  label: string,
  path: "title" | "author" | null,
  simaniaId: number | null,
  expected: number | null,
  suffix = "",
): string {
  const flag = pass ? "PASS" : "FAIL";
  const pathLabel = path ?? "—";
  const got = simaniaId ?? "none";
  const want = expected ?? "none";
  const extra = suffix ? ` (${suffix})` : "";
  return `${flag} ${label} ${pathLabel} ${got} expected ${want}${extra}`;
}

async function runCase(spec: LocCase): Promise<string> {
  let lastLine = formatLine(
    false,
    spec.label,
    null,
    null,
    spec.expectedSimania,
    "provider failure",
  );

  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt > 0) {
      await new Promise((resolve) => setTimeout(resolve, 5000));
    }
    const db = new FakeDb(spec.seed == null ? {} : structuredClone(seeds[spec.seed]));
    try {
      const books = await hardcoverBooks([spec.hardcoverId]);
      const book = books[0];
      if (!book) {
        lastLine = formatLine(
          false,
          spec.label,
          null,
          null,
          spec.expectedSimania,
          "provider failure",
        );
        continue;
      }

      const { simaniaId, path } = await localizeChain(
        db,
        spec.hardcoverId,
        book,
      );
      if (hasPendingEdition(db) && simaniaId == null) {
        lastLine = formatLine(
          false,
          spec.label,
          path,
          simaniaId,
          spec.expectedSimania,
          "provider failure",
        );
        continue;
      }

      const ok = simaniaId === spec.expectedSimania;
      return formatLine(ok, spec.label, path, simaniaId, spec.expectedSimania);
    } catch {
      lastLine = formatLine(
        false,
        spec.label,
        null,
        null,
        spec.expectedSimania,
        "provider failure",
      );
    }
  }

  return lastLine;
}

let data: LocData;
try {
  data = await loadVerifyCases<LocData>("localization");
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  Deno.exit(2);
}
seeds = data.seeds;
loadHardcoverApiKey();

let failed = false;
for (const spec of data.cases) {
  const line = await runCase(spec);
  console.log(line);
  if (line.startsWith("FAIL")) failed = true;
}

Deno.exit(failed ? 1 : 0);
