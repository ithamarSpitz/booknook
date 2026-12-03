import { assert, assertEquals } from "jsr:@std/assert@1";

const sqlFiles = [
  "14_link_changes.sql",
  "15_relink_insert_editions.sql",
];

const grantPattern =
  /grant\s+usage\s+on\s+schema\s+extensions\s+to\s+relink_job\s*;/i;
const rolePattern = /set\s+local\s+role\s+relink_job\s*;/i;

for (const name of sqlFiles) {
  Deno.test(`${name} grants pgTAP schema usage before the relink role`, async () => {
    const sql = await Deno.readTextFile(
      new URL(`../../supabase/tests/${name}`, import.meta.url),
    );

    const grant = sql.search(grantPattern);
    const firstRole = sql.search(rolePattern);
    assert(grant >= 0, `${name} is missing the test-only extensions grant`);
    assert(firstRole >= 0, `${name} does not switch to relink_job`);
    assert(
      grant < firstRole,
      `${name} grants extensions usage after the role switch`,
    );
    assertEquals(sql.trimStart().startsWith("begin;"), true);
    assertEquals(sql.trimEnd().endsWith("rollback;"), true);
  });
}

Deno.test("migrations do not grant extensions usage to relink_job", async () => {
  const migrations = new URL("../../supabase/migrations/", import.meta.url);
  for await (const entry of Deno.readDir(migrations)) {
    if (!entry.isFile || !entry.name.endsWith(".sql")) continue;
    const sql = await Deno.readTextFile(new URL(entry.name, migrations));
    assert(
      !grantPattern.test(sql),
      `${entry.name} contains a relink_job extensions grant`,
    );
  }
});
