import { assertEquals } from "jsr:@std/assert@1";
import { ensureResolved } from "../../supabase/functions/_shared/catalog.ts";
import { createHandler as createLinkEditionHandler } from "../../supabase/functions/link-edition/index.ts";
import { handleRecommendations } from "../../supabase/functions/recommendations/index.ts";
import { selectSeeds } from "../../supabase/functions/recommendations/logic.ts";
import { edition, FakeDb } from "./helpers/fake-db.ts";
import type { EditionRow } from "../../supabase/functions/_shared/types.ts";

const NOW = new Date("2026-10-25T10:00:00.000Z");

function linkRequest(body: Record<string, unknown>) {
  return new Request("http://local/link-edition", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: "Bearer test",
    },
    body: JSON.stringify(body),
  });
}

Deno.test("ensureResolved on unlinked makes no provider calls and returns unchanged", async () => {
  const current = edition({
    simania_id: 501,
    work_id: null,
    resolve_status: "unlinked",
    resolved_at: NOW.toISOString(),
    title: "כותרת",
    author: "מחבר",
  }) as EditionRow;
  const db = new FakeDb({ editions: [current] });
  let calls = 0;
  const result = await ensureResolved(db, current, {
    now: () => NOW,
    wikidataOriginal: async () => {
      calls++;
      return null;
    },
    nliOriginal: async () => {
      calls++;
      return null;
    },
    findHardcoverBook: async () => {
      calls++;
      return null;
    },
  });
  assertEquals(calls, 0);
  assertEquals(result, current);
});

Deno.test("link-edition refuses to change an unlinked edition", async () => {
  const unlinked = edition({
    simania_id: 502,
    work_id: null,
    resolve_status: "unlinked",
    title: "כותרת",
    author: "מחבר",
    details_at: NOW.toISOString(),
  });
  const db = new FakeDb({
    editions: [unlinked],
    recommendations: [{
      user_id: "user-1",
      work_id: "work-1",
      simania_id: null,
      dismissed: false,
    }],
  });
  const handler = createLinkEditionHandler({
    requireUser: async () => "user-1",
    serviceClient: () => db,
    userClient: () => db,
    ensureEdition: async () => unlinked as EditionRow,
  });
  const response = await handler(linkRequest({
    work_id: "work-1",
    simania_id: 502,
    source: "wikidata",
    simania: {
      details: { title: "כותרת", author: "מחבר" },
      rating: null,
    },
  }));
  assertEquals(response.status, 409);
  assertEquals(db.tables.editions[0].resolve_status, "unlinked");
  assertEquals(db.tables.editions[0].work_id, null);
});

Deno.test("link-edition claim update skips a concurrently unlinked edition", async () => {
  const stored = edition({
    simania_id: 504,
    work_id: null,
    resolve_status: "unlinked",
    title: "כותרת",
    author: "מחבר",
    details_at: NOW.toISOString(),
  });
  const stale = { ...stored, resolve_status: "pending" };
  const db = new FakeDb({
    editions: [stored],
    recommendations: [{
      user_id: "user-1",
      work_id: "work-1",
      simania_id: null,
      dismissed: false,
    }],
  });
  const handler = createLinkEditionHandler({
    requireUser: async () => "user-1",
    serviceClient: () => db,
    userClient: () => db,
    ensureEdition: async () => stale as EditionRow,
  });
  const response = await handler(linkRequest({
    work_id: "work-1",
    simania_id: 504,
    source: "wikidata",
    simania: {
      details: { title: "כותרת", author: "מחבר" },
      rating: null,
    },
  }));
  assertEquals(response.status, 409);
  assertEquals(db.tables.editions[0].resolve_status, "unlinked");
  assertEquals(db.tables.editions[0].work_id, null);
});

Deno.test("unlinked shelved editions do not seed recommendations", () => {
  const seeds = selectSeeds([{
    simania_id: 503,
    position: 0,
    added_at: "2026-06-01T00:00:00Z",
    finished_at: null,
    shelf_kind: "read",
    rating: 5,
    title: "כותרת",
    work: null,
  }]);
  assertEquals(seeds.length, 0);
});

Deno.test("recommendations self-heal skips unlinked shelved editions", async () => {
  const resolveCalls: number[] = [];
  const shelved = {
    user_id: "user",
    simania_id: 503,
    added_at: "2026-06-01T00:00:00Z",
    editions: {
      simania_id: 503,
      title: "כותרת",
      work_id: null,
      resolve_status: "unlinked",
      resolved_at: NOW.toISOString(),
    },
  };
  const db = {
    library: [shelved],
    dismissed: [],
    from(table: string) {
      const self = this;
      return {
        select() { return this; },
        eq(column: string, value: unknown) {
          this.filters = [[column, value]];
          return this;
        },
        filters: [] as [string, unknown][],
        order() { return this; },
        limit() { return this; },
        in() { return this; },
        maybeSingle: async () => ({ data: null, error: null }),
        single: async () => ({ data: null, error: null }),
        delete() { return this; },
        update() { return this; },
        then(onfulfilled?: (value: { data: unknown; error: null }) => unknown) {
          let data: unknown = [];
          if (table === "shelf_books") {
            data = self.library.filter((row) =>
              (this as { filters: [string, unknown][] }).filters.every(
                ([col, val]) => (row as Record<string, unknown>)[col] === val,
              )
            );
          }
          if (table === "dismissed_works") data = [];
          return Promise.resolve({ data, error: null }).then(onfulfilled);
        },
      };
    },
    rpc() {
      return Promise.resolve({ data: [], error: null });
    },
  };
  const response = await handleRecommendations(
    new Request("http://local/recommendations", {
      method: "POST",
      headers: {
        Authorization: "Bearer test",
        "Content-Type": "application/json",
      },
      body: "{}",
    }),
    {
      authenticate: async () => "user",
      userDatabase: () => db as never,
      serviceDatabase: () => db as never,
      ensureResolved: async (_db, row) => {
        resolveCalls.push(row.simania_id);
        return row;
      },
    },
  );
  assertEquals(response.status, 200);
  assertEquals(resolveCalls.length, 0);
});
