import { assertEquals } from "jsr:@std/assert@1";
import { createHandler } from "../../supabase/functions/add-book/index.ts";
import type { EditionRow } from "../../supabase/functions/_shared/types.ts";
import { edition, FakeDb } from "./helpers/fake-db.ts";

function request(simaniaId: number) {
  return new Request("http://local/add-book", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer test" },
    body: JSON.stringify({ simania_id: simaniaId, shelf_id: "shelf-target" }),
  });
}

function duplicateDb(rows: Record<string, unknown>[], editions: Record<string, unknown>[] = []) {
  const db = new FakeDb({
    shelves: [{ id: "shelf-target", user_id: "user-test" }],
    shelf_books: rows,
    editions,
  });
  db.nextInsertError = {
    code: "23505",
    message: "duplicate",
    details: "shelf_books_user_work_key",
  };
  return db;
}

Deno.test("add-book conflict identifies the same stored edition", async () => {
  const simaniaId = 701;
  const callerDb = duplicateDb([{
    user_id: "user-test",
    simania_id: simaniaId,
    shelf_id: "shelf-existing",
  }]);
  const current = edition({ simania_id: simaniaId }) as EditionRow;
  const response = await createHandler({
    requireUser: async () => "user-test",
    serviceClient: () => new FakeDb(),
    userClient: () => callerDb,
    ensureEdition: async () => current,
    ensureResolved: async () => current,
  })(request(simaniaId));

  assertEquals(response.status, 409);
  assertEquals((await response.json()).existing, {
    simania_id: simaniaId,
    shelf_id: "shelf-existing",
  });
});

Deno.test("add-book conflict identifies another edition of the same work", async () => {
  const attemptedId = 702;
  const storedId = 703;
  const workId = "work-shared";
  const callerDb = duplicateDb(
    [{ user_id: "user-test", simania_id: storedId, shelf_id: "shelf-existing" }],
    [{ simania_id: attemptedId, work_id: workId }, { simania_id: storedId, work_id: workId }],
  );
  const current = edition({ simania_id: attemptedId, work_id: workId }) as EditionRow;
  const response = await createHandler({
    requireUser: async () => "user-test",
    serviceClient: () => new FakeDb(),
    userClient: () => callerDb,
    ensureEdition: async () => current,
    ensureResolved: async () => current,
  })(request(attemptedId));

  assertEquals(response.status, 409);
  assertEquals((await response.json()).existing, {
    simania_id: storedId,
    shelf_id: "shelf-existing",
  });
});

Deno.test("add-book conflict chunks a large same-work lookup", async () => {
  const attemptedId = 801;
  const workId = "work-many-editions";
  const siblingIds = Array.from({ length: 205 }, (_, index) => 1000 + index);
  const storedId = siblingIds.at(-1)!;
  const callerDb = duplicateDb(
    [{ user_id: "user-test", simania_id: storedId, shelf_id: "shelf-existing" }],
    [
      { simania_id: attemptedId, work_id: workId },
      ...siblingIds.map((simania_id) => ({ simania_id, work_id: workId })),
    ],
  );
  const current = edition({ simania_id: attemptedId, work_id: workId }) as EditionRow;
  const response = await createHandler({
    requireUser: async () => "user-test",
    serviceClient: () => new FakeDb(),
    userClient: () => callerDb,
    ensureEdition: async () => current,
    ensureResolved: async () => current,
  })(request(attemptedId));

  assertEquals(response.status, 409);
  assertEquals((await response.json()).existing, {
    simania_id: storedId,
    shelf_id: "shelf-existing",
  });
  assertEquals(callerDb.selectCounts.shelf_books, 4);
});

class LookupFailureDb extends FakeDb {
  shelfBookCalls = 0;

  override from(table: string): ReturnType<FakeDb["from"]> {
    if (table === "shelf_books" && ++this.shelfBookCalls > 1) {
      throw new Error("lookup failed");
    }
    return super.from(table);
  }
}

Deno.test("add-book conflict returns null when the existing lookup fails", async () => {
  const attemptedId = 704;
  const callerDb = new LookupFailureDb({
    shelves: [{ id: "shelf-target", user_id: "user-test" }],
  });
  callerDb.nextInsertError = {
    code: "23505",
    message: "duplicate",
    details: "shelf_books_user_work_key",
  };
  const current = edition({ simania_id: attemptedId, work_id: "work-missing" }) as EditionRow;
  const response = await createHandler({
    requireUser: async () => "user-test",
    serviceClient: () => new FakeDb(),
    userClient: () => callerDb,
    ensureEdition: async () => current,
    ensureResolved: async () => current,
  })(request(attemptedId));

  assertEquals(response.status, 409);
  assertEquals((await response.json()).existing, null);
});
