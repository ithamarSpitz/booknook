import { assert, assertEquals, assertMatch } from "jsr:@std/assert@1";

const migration = await Deno.readTextFile(
  new URL(
    "../../supabase/migrations/20261225000100_fix_reports.sql",
    import.meta.url,
  ),
);

const normalized = migration.replace(/\s+/g, " ").toLowerCase();

Deno.test("fix report tables enable RLS without authenticated update/delete policies", () => {
  assertMatch(
    normalized,
    /alter table public\.fix_reports enable row level security/,
  );
  assertMatch(
    normalized,
    /alter table public\.fix_messages enable row level security/,
  );

  const policies = [
    ...normalized.matchAll(
      /create policy ([^ ]+) on ([^ ]+) for ([^ ]+) to authenticated/g,
    ),
  ];
  assert(
    policies.some((match) =>
      match[2] === "public.fix_reports" && match[3] === "select"
    ),
  );
  assert(
    policies.some((match) =>
      match[2] === "public.fix_reports" && match[3] === "insert"
    ),
  );
  assert(
    policies.some((match) =>
      match[2] === "public.fix_messages" && match[3] === "select"
    ),
  );
  assert(
    policies.some((match) =>
      match[2] === "public.fix_messages" && match[3] === "insert"
    ),
  );
  assertEquals(
    policies.filter((match) =>
      (match[2] === "public.fix_reports" ||
        match[2] === "public.fix_messages") &&
      (match[3] === "update" || match[3] === "delete")
    ).length,
    0,
  );
});

Deno.test("fix schema grants nothing to anon", () => {
  assertEquals(/\bgrant\b[^;]*\bto anon\b/.test(normalized), false);
});

Deno.test("fix functions are security definer with an empty search path", () => {
  for (
    const name of [
      "touch_fix_report_from_message",
      "create_fix_report",
      "approve_fix_proposal",
      "mark_fix_report_seen",
    ]
  ) {
    const start = normalized.indexOf(`create function public.${name}`);
    assert(start >= 0, `${name} must exist`);
    const body = normalized.slice(start, normalized.indexOf("$$;", start) + 3);
    assertMatch(body, /security definer/);
    assertMatch(body, /set search_path = ''/);
  }
});

Deno.test("fix image bucket is inserted with public false", () => {
  assertMatch(
    normalized,
    /insert into storage\.buckets \(id, name, public, file_size_limit, allowed_mime_types\) values \( 'fix-images', 'fix-images', false,/,
  );
});
