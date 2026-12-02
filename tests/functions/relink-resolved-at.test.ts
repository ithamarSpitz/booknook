import { assertEquals, assertStringIncludes } from "jsr:@std/assert@1";
import type { Sql } from "npm:postgres@3.4.5";
import type { RelinkPlanRow } from "../../scripts/lib/relink-plan.ts";
import {
  applyChanges,
  type LinkChange,
  loadChanges,
} from "../../scripts/relink-revert.ts";
import { applyRow } from "../../scripts/relink.ts";

type Query = { text: string; values: unknown[] };

function recordingSql(updateRow?: Record<string, unknown>) {
  const queries: Query[] = [];
  const sql = {
    begin: async (callback: (tx: Sql) => Promise<void>) => {
      const tx = Object.assign(
        (strings: TemplateStringsArray, ...values: unknown[]) => {
          const text = strings.join("?");
          queries.push({ text, values });
          const result = text.includes("update public.editions") && updateRow
            ? Object.assign([updateRow], { count: 1 })
            : Object.assign([], { count: 1 });
          return Promise.resolve(result);
        },
        { json: (value: unknown) => value },
      ) as unknown as Sql;
      await callback(tx);
    },
  } as unknown as Sql;
  return { sql, queries };
}

const planRow = (): RelinkPlanRow => ({
  simania_id: 91001,
  work_id_before: null,
  work_id_after: "work-after",
  status_before: "pending",
  status_after: "wikidata",
  action: "link",
  rule: "match:forward",
  route: "forward",
  evidence: { source: "invented" },
  matcher_version: 5,
  run_id: "run-live",
});

const change = (evidence?: Record<string, unknown>): LinkChange => ({
  id: 81,
  simania_id: 91001,
  work_id_before: null,
  work_id_after: "work-after",
  status_before: "pending",
  status_after: "wikidata",
  evidence,
  matcher_version: 5,
  created_at: "2031-01-01T00:00:00Z",
});

Deno.test("applyRow records returned resolved_at_before in evidence", async () => {
  const timestamp = "2030-06-01T02:03:04Z";
  const { sql, queries } = recordingSql({ resolved_at_before: timestamp });
  await applyRow(sql, planRow(), new Date("2031-01-01T00:00:00Z"));

  assertStringIncludes(queries[0].text, "returning old.resolved_at");
  assertEquals(
    queries[1].values.find((value) =>
      typeof value === "object" && value !== null && "source" in value
    ),
    {
      source: "invented",
      resolved_at_before: timestamp,
    } as Record<string, unknown>,
  );
});

Deno.test("applyRow records null when update returns no timestamp row", async () => {
  const { sql, queries } = recordingSql();
  await applyRow(sql, planRow(), new Date("2031-01-01T00:00:00Z"));

  assertEquals(
    queries[1].values.find((value) =>
      typeof value === "object" && value !== null && "source" in value
    ),
    {
      source: "invented",
      resolved_at_before: null,
    } as Record<string, unknown>,
  );
});

for (
  const test of [
    {
      name: "timestamp",
      evidence: { resolved_at_before: "2030-05-01T00:00:00Z" },
      present: true,
      value: "2030-05-01T00:00:00Z",
    },
    {
      name: "explicit null",
      evidence: { resolved_at_before: null },
      present: true,
      value: null,
    },
    { name: "missing key", evidence: {}, present: false, value: null },
  ]
) {
  Deno.test(`applyChanges restores ${test.name}`, async () => {
    const { sql, queries } = recordingSql({
      resolved_at_before: "2031-01-01T00:00:00Z",
    });
    await applyChanges(sql, "source-run", "revert-run", [
      change(test.evidence),
    ]);

    assertStringIncludes(queries[0].text, "else now() end");
    assertEquals(queries[0].values[2], test.present);
    assertEquals(queries[0].values[3], test.value);
  });
}

Deno.test("revert audit evidence captures the timestamp before revert", async () => {
  const timestamp = "2031-01-01T00:00:00Z";
  const { sql, queries } = recordingSql({ resolved_at_before: timestamp });
  await applyChanges(sql, "source-run", "revert-run", [change({})]);

  assertEquals(
    queries[1].values.find((value) =>
      typeof value === "object" && value !== null &&
      "reverted_change_id" in value
    ),
    {
      reverted_change_id: 81,
      resolved_at_before: timestamp,
    } as Record<string, unknown>,
  );
});

Deno.test("loadChanges selects evidence", async () => {
  let query = "";
  const sql = ((strings: TemplateStringsArray) => {
    query = strings.join("?");
    return Promise.resolve([]);
  }) as unknown as Sql;
  await loadChanges(sql, "source-run");
  assertStringIncludes(query, "status_after, evidence, matcher_version");
});
