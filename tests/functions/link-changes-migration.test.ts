import { assert, assertEquals } from "jsr:@std/assert@1";

const migrationUrl = new URL(
  "../../supabase/migrations/20261203000100_link_changes.sql",
  import.meta.url,
);
const migration = await Deno.readTextFile(migrationUrl);

Deno.test("relink migration never grants row-security bypass", () => {
  assert(!/bypassrls/i.test(migration));
});

Deno.test("every relink policy targets only relink_job", () => {
  const statements = migration.match(/create\s+policy\b[\s\S]*?;/gi) ?? [];
  assertEquals(statements.length, 10);

  for (const statement of statements) {
    const roles = statement.match(
      /\bto\s+([\s\S]*?)(?=\s+using\s*\(|\s+with\s+check\s*\()/i,
    )?.[1].trim();
    assert(roles);
    assertEquals(roles, "relink_job");
    assert(!roles.includes(","));
  }
});

Deno.test("relink migration does not alter or broadly drop policies", () => {
  assert(!/alter\s+policy/i.test(migration));

  const created = new Set(
    [...migration.matchAll(/create\s+policy\s+([a-z_][a-z0-9_]*)/gi)]
      .map((match) => match[1].toLowerCase()),
  );
  const drops = [
    ...migration.matchAll(
      /drop\s+policy\s+(if\s+exists\s+)?([a-z_][a-z0-9_]*)/gi,
    ),
  ];
  for (const drop of drops) {
    assert(drop[1], "dropped policies must use IF EXISTS");
    assert(created.has(drop[2].toLowerCase()));
  }
});
