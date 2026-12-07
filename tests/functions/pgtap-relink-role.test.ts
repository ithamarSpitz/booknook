import { assert, assertEquals } from "jsr:@std/assert@1";

const sqlFiles = [
  "14_link_changes.sql",
  "15_relink_insert_editions.sql",
];

const grantPattern =
  /grant\s+usage\s+on\s+schema\s+extensions\s+to\s+relink_job\s*;/i;
const membershipGrantPattern =
  /grant\s+relink_job\s+to\s+current_user\s*;/i;
const anyMembershipGrantPattern = /grant\s+relink_job\s+to\b/i;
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

for (const name of sqlFiles) {
  Deno.test(`${name} grants test DB membership inside the transaction before the relink role`, async () => {
    const sql = await Deno.readTextFile(
      new URL(`../../supabase/tests/${name}`, import.meta.url),
    );

    const begin = sql.search(/\bbegin\s*;/i);
    const membershipGrant = sql.search(membershipGrantPattern);
    const firstRole = sql.search(rolePattern);
    const rollback = sql.search(/\brollback\s*;/i);
    assert(begin >= 0, `${name} is missing begin`);
    assert(
      membershipGrant >= 0,
      `${name} is missing the test-only relink_job membership grant`,
    );
    assert(firstRole >= 0, `${name} does not switch to relink_job`);
    assert(rollback >= 0, `${name} is missing rollback`);
    assert(
      begin < membershipGrant && membershipGrant < rollback,
      `${name} grants relink_job membership outside begin/rollback`,
    );
    assert(
      membershipGrant < firstRole,
      `${name} grants relink_job membership after the role switch`,
    );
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

Deno.test("migrations do not grant relink_job membership", async () => {
  const migrations = new URL("../../supabase/migrations/", import.meta.url);
  for await (const entry of Deno.readDir(migrations)) {
    if (!entry.isFile || !entry.name.endsWith(".sql")) continue;
    const sql = await Deno.readTextFile(new URL(entry.name, migrations));
    assert(
      !anyMembershipGrantPattern.test(sql),
      `${entry.name} contains a relink_job membership grant`,
    );
  }
});

Deno.test("data-modifying CTEs in pgTAP tests are top-level", async () => {
  const tests = new URL("../../supabase/tests/", import.meta.url);
  const dataModifyingCte =
    /\bwith\s+[a-z_][a-z0-9_]*\s+as\s*\(\s*(?:insert|update|delete)\b/is;
  // Heuristic: reject a DML CTE when `with` immediately follows an opening
  // parenthesis, or when the CTE occurs anywhere inside a $$...$$ SQL string.
  const nestedInParentheses =
    /\(\s*with\s+[a-z_][a-z0-9_]*\s+as\s*\(\s*(?:insert|update|delete)\b/is;
  const dollarQuotedStrings = /\$\$([\s\S]*?)\$\$/g;

  for await (const entry of Deno.readDir(tests)) {
    if (!entry.isFile || !entry.name.endsWith(".sql")) continue;
    const sql = await Deno.readTextFile(new URL(entry.name, tests));
    assert(
      !nestedInParentheses.test(sql),
      `${entry.name} nests a data-modifying CTE inside parentheses`,
    );
    for (const match of sql.matchAll(dollarQuotedStrings)) {
      assert(
        !dataModifyingCte.test(match[1]),
        `${entry.name} puts a data-modifying CTE inside a $$...$$ string`,
      );
    }
  }
});
