// Operator data file loader for verify:fallback and verify:localization (S57).
// Real-book cases live outside the repository in ${BOOKNOOK_VERIFY_CASES_DIR}.

export const VERIFY_CASES_ENV = "BOOKNOOK_VERIFY_CASES_DIR";

export class VerifyCasesMissing extends Error {
  constructor(message: string) {
    super(message);
    this.name = "VerifyCasesMissing";
  }
}

export interface VerifyCasesDeps {
  readTextFile: (path: string) => Promise<string>;
  env: { get(name: string): string | undefined };
}

const defaultDeps: VerifyCasesDeps = {
  readTextFile: (path) => Deno.readTextFile(path),
  env: { get: (name) => Deno.env.get(name) },
};

type Obj = Record<string, unknown>;

function fail(path: string, what: string): never {
  throw new Error(`verify cases: invalid ${path}: expected ${what}`);
}

function obj(value: unknown, path: string): Obj {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    fail(path, "object");
  }
  return value as Obj;
}

function arr(value: unknown, path: string): unknown[] {
  if (!Array.isArray(value)) fail(path, "array");
  return value as unknown[];
}

function str(o: Obj, key: string, path: string): void {
  if (typeof o[key] !== "string") fail(`${path}.${key}`, "string");
}

function int(o: Obj, key: string, path: string): void {
  if (!Number.isInteger(o[key])) fail(`${path}.${key}`, "integer");
}

function eachItem(
  root: Obj,
  key: string,
  check: (item: Obj, path: string) => void,
): void {
  arr(root[key], key).forEach((item, i) => {
    const path = `${key}[${i}]`;
    check(obj(item, path), path);
  });
}

function book(item: Obj, path: string): void {
  str(item, "title", path);
  str(item, "author", path);
}

function validateFallback(root: Obj): void {
  eachItem(root, "expected", (item, path) => {
    book(item, path);
    arr(item.expected, `${path}.expected`).forEach((n, i) => {
      if (!Number.isInteger(n)) fail(`${path}.expected[${i}]`, "integer");
    });
  });
  eachItem(root, "guard", (item, path) => {
    book(item, path);
    int(item, "forbidden", path);
  });
  eachItem(root, "no_decision", book);
  eachItem(root, "optional", (item, path) => {
    book(item, path);
    int(item, "allowed", path);
  });
}

function validateLocalization(root: Obj): void {
  const seeds = obj(root.seeds, "seeds");
  for (const [name, tables] of Object.entries(seeds)) {
    for (
      const [table, rows] of Object.entries(obj(tables, `seeds.${name}`))
    ) {
      arr(rows, `seeds.${name}.${table}`).forEach((row, i) =>
        obj(row, `seeds.${name}.${table}[${i}]`)
      );
    }
  }
  eachItem(root, "cases", (item, path) => {
    int(item, "hardcoverId", path);
    str(item, "label", path);
    if (item.expectedSimania !== null && !Number.isInteger(item.expectedSimania)) {
      fail(`${path}.expectedSimania`, "integer or null");
    }
    if (item.seed !== null) {
      if (typeof item.seed !== "string") fail(`${path}.seed`, "string or null");
      if (!Object.hasOwn(seeds, item.seed)) {
        fail(`${path}.seed`, "a name defined in seeds");
      }
    }
  });
}

export async function loadVerifyCases<T>(
  name: "fallback" | "localization",
  deps: Partial<VerifyCasesDeps> = {},
): Promise<T> {
  const { readTextFile, env } = { ...defaultDeps, ...deps };
  const dir = env.get(VERIFY_CASES_ENV)?.trim();
  if (!dir) {
    throw new VerifyCasesMissing(
      `${VERIFY_CASES_ENV} is not set; it must name the directory that holds ${name}.json`,
    );
  }
  const path = `${dir.replace(/\/+$/, "")}/${name}.json`;
  let text: string;
  try {
    text = await readTextFile(path);
  } catch {
    throw new VerifyCasesMissing(
      `${VERIFY_CASES_ENV}: cannot read ${path}`,
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error(`verify cases: ${path} is not valid JSON`);
  }
  const root = obj(parsed, "$");
  if (name === "fallback") validateFallback(root);
  else validateLocalization(root);
  return parsed as T;
}
