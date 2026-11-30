import { assertEquals } from "jsr:@std/assert@1";
import { FakeTime } from "jsr:@std/testing@1/time";
import { statsSession } from "../../scripts/lib/provider-stats.ts";

Deno.test("a call that never settles logs one stalled line and counts it", async () => {
  const time = new FakeTime();
  try {
    const lines: string[] = [];
    const session = statsSession(undefined, Date.now, {
      stallMs: 1000,
      log: (l) => lines.push(l),
    });
    const never = (() => new Promise<Response>(() => {})) as typeof fetch;
    session.wrap(never)("https://api.hardcover.app/v1/graphql?k=secret", {
      method: "POST",
      body: "secret-body",
    });
    await time.tickAsync(5000);
    assertEquals(lines.length, 1);
    assertEquals(JSON.parse(lines[0]).stalled.group, "hardcover");
    assertEquals(
      JSON.parse(lines[0]).stalled.url,
      "https://api.hardcover.app/v1/graphql",
    );
    assertEquals(session.stats.hardcover.stalled, 1);
    assertEquals(JSON.parse(session.line()).providers.hardcover.stalled, 1);
    // Leave the pending timer-free promise; the guard's timer already fired.
  } finally {
    time.restore();
  }
});

Deno.test("a call that settles before STALL_MS logs nothing and leaks no timer", async () => {
  const time = new FakeTime();
  try {
    const lines: string[] = [];
    const session = statsSession(undefined, Date.now, {
      stallMs: 1000,
      log: (l) => lines.push(l),
    });
    const ok = (() =>
      new Promise<Response>((r) =>
        setTimeout(() => r(new Response("{}")), 100)
      )) as typeof fetch;
    const rejects = (() =>
      Promise.reject(new Error("x"))) as typeof fetch;
    const p = session.wrap(ok)("https://simania.co.il/api/mcp");
    await time.tickAsync(100);
    await p;
    await session.wrap(rejects)("https://simania.co.il/api/mcp").catch(() => {});
    await time.tickAsync(5000);
    assertEquals(lines, []);
    assertEquals(session.stats.simania.stalled, 0);
  } finally {
    time.restore();
  }
});
