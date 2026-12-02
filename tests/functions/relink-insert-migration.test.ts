import { assert, assertEquals } from "jsr:@std/assert@1";

const migrationUrls = [
  new URL(
    "../../supabase/migrations/20261203000100_link_changes.sql",
    import.meta.url,
  ),
  new URL(
    "../../supabase/migrations/20261204000100_relink_job_insert_editions.sql",
    import.meta.url,
  ),
];
const migrations = (await Promise.all(
  migrationUrls.map((url) => Deno.readTextFile(url)),
)).join("\n");

Deno.test("relink migrations never grant delete or row-security bypass", () => {
  assert(!/grant\s+delete\b/i.test(migrations));
  assert(!/for\s+delete\b/i.test(migrations));
  assert(!/bypassrls/i.test(migrations));
});

Deno.test("every relink policy targets only relink_job", () => {
  const statements = migrations.match(/create\s+policy\b[\s\S]*?;/gi) ?? [];
  assertEquals(statements.length, 11);
  for (const statement of statements) {
    const roles = statement.match(
      /\bto\s+([\s\S]*?)(?=\s+using\s*\(|\s+with\s+check\s*\()/i,
    )?.[1].trim();
    assertEquals(roles, "relink_job");
  }
});

Deno.test("edition insert grant is column-scoped and cannot set work_id", () => {
  const grant = migrations.match(
    /grant\s+insert\s*\(([\s\S]*?)\)\s+on\s+table\s+public\.editions\s+to\s+relink_job/i,
  );
  assert(grant);
  const columns = grant[1].split(",").map((column) => column.trim());
  assertEquals(columns.length, 15);
  assert(!columns.includes("work_id"));
});

Deno.test("edition insert policy requires an unlinked row", () => {
  assert(
    /create\s+policy\s+editions_insert_relink_job[\s\S]*?for\s+insert\s+to\s+relink_job\s+with\s+check\s*\(\s*work_id\s+is\s+null\s*\)/i
      .test(migrations),
  );
});
