import { assertEquals } from "jsr:@std/assert@1";
import type { Sql } from "npm:postgres@3.4.5";
import {
  applyChanges,
  type LinkChange,
  main,
} from "../../scripts/relink-revert.ts";

const changes: LinkChange[] = [
  {
    id: 2,
    simania_id: 102,
    work_id_before: null,
    work_id_after: "work-inserted",
    status_before: "pending",
    status_after: "wikidata",
    evidence: { edition_inserted: true },
    matcher_version: 1,
    created_at: "2030-01-02T00:00:00Z",
  },
  {
    id: 1,
    simania_id: 101,
    work_id_before: "work-before",
    work_id_after: "work-after",
    status_before: "nli",
    status_after: "wikidata",
    evidence: {},
    matcher_version: 1,
    created_at: "2030-01-01T00:00:00Z",
  },
];

function recordingSql() {
  const updateStatuses: unknown[] = [];
  const sql = {
    begin: async (callback: (tx: Sql) => Promise<void>) => {
      const tx = Object.assign(
        (strings: TemplateStringsArray, ...values: unknown[]) => {
          const text = strings.join("?");
          if (text.includes("update public.editions")) {
            updateStatuses.push(values[1]);
            const rows = [{ resolved_at_before: null }];
            return Promise.resolve(Object.assign(rows, { count: 1 }));
          }
          return Promise.resolve(Object.assign([], { count: 1 }));
        },
        { json: (value: unknown) => value },
      ) as unknown as Sql;
      await callback(tx);
    },
  } as unknown as Sql;
  return { sql, updateStatuses };
}

Deno.test("revert preview and apply use the same resulting statuses", async () => {
  const logged: string[] = [];
  const previewSql = { end: () => Promise.resolve() } as unknown as Sql;
  const previewCode = await main(["--run", "source-run"], {
    openProdDb: () => Promise.resolve(previewSql),
    loadChanges: () => Promise.resolve(changes),
    log: (line) => logged.push(line),
  });
  const previewStatuses = logged.slice(0, 2).map((line) =>
    JSON.parse(line).status_after
  );

  const { sql, updateStatuses } = recordingSql();
  await applyChanges(sql, "source-run", "revert-run", changes);

  assertEquals(previewCode, 0);
  assertEquals(previewStatuses, ["unlinked", "nli"]);
  assertEquals(updateStatuses, previewStatuses);
});
