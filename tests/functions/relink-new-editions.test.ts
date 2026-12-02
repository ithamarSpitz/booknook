import { assertEquals, assertStringIncludes } from "jsr:@std/assert@1";
import type { Sql } from "npm:postgres@3.4.5";
import type { EditionRow } from "../../supabase/functions/_shared/types.ts";
import {
  buildRelinkPlan,
  type RelinkPlanRow,
  type RelinkWork,
} from "../../scripts/lib/relink-plan.ts";
import { applyChanges, type LinkChange } from "../../scripts/relink-revert.ts";
import { applyRow } from "../../scripts/relink.ts";

type Query = { text: string; values: unknown[] };

function recordingSql() {
  const transactions: Query[][] = [];
  const sql = {
    begin: async (callback: (tx: Sql) => Promise<void>) => {
      const queries: Query[] = [];
      transactions.push(queries);
      const tx = Object.assign(
        (strings: TemplateStringsArray, ...values: unknown[]) => {
          const text = strings.join("?");
          queries.push({ text, values });
          const rows = text.includes("update public.editions")
            ? [{ resolved_at_before: null }]
            : [];
          return Promise.resolve(Object.assign(rows, { count: 1 }));
        },
        { json: (value: unknown) => value },
      ) as unknown as Sql;
      await callback(tx);
    },
  } as unknown as Sql;
  return { sql, transactions };
}

const edition = (simaniaId: number): EditionRow => ({
  simania_id: simaniaId,
  work_id: null,
  resolve_status: "pending",
  resolved_at: null,
  title: "Invented Lantern",
  author: "Invented Creator",
  translator: null,
  publisher: "Invented Press",
  series: null,
  category: null,
  year: 2032,
  pages: 240,
  description: null,
  cover_url: null,
  simania_rating: null,
  simania_rating_count: null,
  details_at: "2032-01-01T00:00:00Z",
});

const planRow = (existed: boolean): RelinkPlanRow => {
  const target = edition(92001);
  return {
    simania_id: target.simania_id,
    work_id_before: null,
    work_id_after: "work-invented",
    status_before: "pending",
    status_after: "wikidata",
    action: "link",
    rule: "match:forward",
    route: "forward",
    evidence: {},
    matcher_version: 8,
    run_id: "run-invented",
    existed,
    ...(existed ? {} : { edition: target }),
  };
};

Deno.test("new-edition apply inserts, links, audits, and records state in one transaction", async () => {
  const { sql, transactions } = recordingSql();
  await applyRow(sql, planRow(false), new Date("2032-02-01T00:00:00Z"));

  assertEquals(transactions.length, 1);
  const queries = transactions[0];
  assertEquals(queries.length, 4);
  assertStringIncludes(queries[0].text, "insert into public.editions");
  assertStringIncludes(queries[0].text, "on conflict (simania_id) do nothing");
  assertStringIncludes(queries[1].text, "update public.editions");
  assertStringIncludes(queries[2].text, "insert into public.link_changes");
  assertEquals(
    queries[2].values.some((value) =>
      typeof value === "object" && value !== null &&
      (value as Record<string, unknown>).edition_inserted === true
    ),
    true,
  );
  assertStringIncludes(queries[3].text, "insert into public.work_match_state");
});

Deno.test("existing-edition apply retains the three-statement path", async () => {
  const { sql, transactions } = recordingSql();
  await applyRow(sql, planRow(true), new Date("2032-02-01T00:00:00Z"));
  assertEquals(transactions[0].length, 3);
  assertStringIncludes(transactions[0][0].text, "update public.editions");
});

Deno.test("planner carries new edition fields only for a new proposal", async () => {
  const makeWork = (id: string, numericId: number): RelinkWork => ({
    id,
    hardcover_id: numericId,
    original_title: "Invented Lantern",
    original_authors: ["Invented Creator"],
    editions: [],
    match_state: null,
  });
  const run = (existed: boolean, id: string, numericId: number) => {
    const target = edition(numericId);
    return buildRelinkPlan([makeWork(id, numericId)], {
      matcherVersion: 8,
      runId: "run-invented",
      now: new Date("2032-02-01T00:00:00Z"),
      incremental: true,
      minHardcover: 1500,
      match: () =>
        Promise.resolve({
          proposal: {
            simania_id: target.simania_id,
            edition: target,
            existed,
            via: "forward",
            status: "wikidata",
            book: {
              id: numericId,
              title: target.title,
              cached_contributors: [],
            },
          },
          skipped: null,
          evidence: null,
          failures: [],
          route: "forward",
          duplicateOf: null,
        }),
      audit: () => Promise.resolve({ reasons: [] }),
    });
  };

  const added = (await run(false, "work-new", 92002)).rows[0];
  assertEquals(added.existed, false);
  assertEquals(Object.keys(added.edition ?? {}).sort(), [
    "author",
    "category",
    "cover_url",
    "description",
    "details_at",
    "pages",
    "publisher",
    "resolve_status",
    "series",
    "simania_id",
    "simania_rating",
    "simania_rating_count",
    "title",
    "translator",
    "year",
  ]);

  const existing = (await run(true, "work-existing", 92003)).rows[0];
  assertEquals(existing.existed, true);
  assertEquals(existing.edition, undefined);
});

Deno.test("revert of an inserted edition leaves an unlinked orphan and never deletes", async () => {
  const { sql, transactions } = recordingSql();
  const change: LinkChange = {
    id: 71,
    simania_id: 92004,
    work_id_before: null,
    work_id_after: "work-invented",
    status_before: "pending",
    status_after: "wikidata",
    evidence: { resolved_at_before: null, edition_inserted: true },
    matcher_version: 8,
    created_at: "2032-02-01T00:00:00Z",
  };
  await applyChanges(sql, "run-invented", "revert-invented", [change]);

  const queries = transactions[0];
  assertEquals(queries.length, 2);
  assertStringIncludes(queries[0].text, "update public.editions");
  assertEquals(queries[0].values.includes(null), true);
  assertEquals(queries[0].values.includes("unlinked"), true);
  assertEquals(
    queries[1].values.some((value) =>
      typeof value === "object" && value !== null &&
      (value as Record<string, unknown>).edition_inserted_reverted === true
    ),
    true,
  );
  assertEquals(queries.some((query) => /\bdelete\b/i.test(query.text)), false);
});
