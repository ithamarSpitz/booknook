import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { readFile } from "node:fs/promises";

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

async function apiWithSession() {
  const path = new URL("../../public/js/api.js", import.meta.url);
  let source = await readFile(path, "utf8");
  source = source
    .replace(/import \{ createClient \}[^;]+;/, `const createClient = () => ({
      auth: { getSession: async () => ({ data: { session: { access_token: "test-token" } } }) }
    });`)
    .replace(/import \{ SUPABASE_URL, SUPABASE_ANON_KEY, FUNCTIONS_URL \}[^;]+;/,
      `const SUPABASE_URL = "http://local";
       const SUPABASE_ANON_KEY = "anon";
       const FUNCTIONS_URL = "http://local/functions";`);
  return import(`data:text/javascript;base64,${Buffer.from(source).toString("base64")}#${Math.random()}`);
}

describe("callFunction response metadata", () => {
  it("keeps status and the authoritative existing copy on a conflict", async () => {
    globalThis.fetch = async () => Response.json({
      error: "duplicate",
      existing: { simania_id: 701, shelf_id: "shelf-old" },
    }, { status: 409 });
    const api = await apiWithSession();
    await assert.rejects(
      () => api.callFunction("add-book", {}),
      (error) => error.message === "duplicate"
        && error.status === 409
        && error.existing.simania_id === 701
        && error.existing.shelf_id === "shelf-old",
    );
  });

  it("keeps status without inventing existing on other failures", async () => {
    globalThis.fetch = async () => Response.json({ error: "failed" }, { status: 500 });
    const api = await apiWithSession();
    await assert.rejects(
      () => api.callFunction("add-book", {}),
      (error) => error.status === 500 && !Object.hasOwn(error, "existing"),
    );
  });

  it("returns successful JSON unchanged", async () => {
    globalThis.fetch = async () => Response.json({ ok: true });
    const api = await apiWithSession();
    assert.deepEqual(await api.callFunction("test", {}), { ok: true });
  });
});
