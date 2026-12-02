import {
  assertEquals,
  assertRejects,
  assertStrictEquals,
} from "jsr:@std/assert@1.0.14";
import {
  createNliAuthorMemo,
  createPageProvider,
  PageBlockedError,
  PageCapError,
  PageErrorsError,
  PageServerError,
} from "../../scripts/lib/page-provider.ts";

const answer = { title: "Invented Volume" };
const defaults = {
  pageCached: () => Promise.resolve(false),
  pageCap: 500,
  spacingMs: 0,
  warn: (_message: string) => {},
};

Deno.test("page provider memoizes answers but not rejections", async () => {
  let calls = 0;
  const memoized = createPageProvider({
    ...defaults,
    rawPage: () => {
      calls++;
      return Promise.resolve(answer);
    },
  });
  assertEquals(await memoized.provider(101), answer);
  assertEquals(await memoized.provider(101), answer);
  assertEquals(calls, 1);
  assertEquals(memoized.stats().page_calls, 2);

  const failure = new Error("invented failure");
  const rejected = createPageProvider({
    ...defaults,
    rawPage: () => {
      calls++;
      return Promise.reject(failure);
    },
  });
  await assertRejects(() => rejected.provider(202));
  await assertRejects(() => rejected.provider(202));
  assertEquals(calls, 3);
});

Deno.test("cached pages skip spacing and the live cap", async () => {
  const sleeps: number[] = [];
  const page = createPageProvider({
    rawPage: () => Promise.resolve(answer),
    pageCached: (id) => Promise.resolve(id === 301),
    pageCap: 1,
    spacingMs: 1000,
    now: () => 10_000,
    sleep: (ms) => {
      sleeps.push(ms);
      return Promise.resolve();
    },
    warn: defaults.warn,
  });
  await page.provider(301);
  await page.provider(302);
  await assertRejects(() => page.provider(303), PageCapError);
  assertEquals(sleeps, []);
  assertEquals(page.stats(), {
    page_fetches: 1,
    page_calls: 3,
    page_errors: 0,
  });
});

Deno.test("one page 5xx warns, counts an error and returns null", async () => {
  const warnings: string[] = [];
  const page = createPageProvider({
    ...defaults,
    rawPage: (id) => Promise.reject(new PageServerError(id, 503)),
    warn: (message) => warnings.push(message),
  });
  assertEquals(await page.provider(401), null);
  assertEquals(page.stats().page_errors, 1);
  assertEquals(JSON.parse(warnings[0]), {
    warn: "simania_page_error",
    simania_id: 401,
    status: 503,
  });
});

Deno.test("three consecutive live page 5xx stop the provider", async () => {
  const page = createPageProvider({
    ...defaults,
    rawPage: (id) => Promise.reject(new PageServerError(id, 502)),
  });
  assertEquals(await page.provider(501), null);
  assertEquals(await page.provider(502), null);
  const error = await assertRejects(
    () => page.provider(503),
    PageErrorsError,
  );
  assertEquals(error.consecutive, 3);
  assertEquals(error.pageErrors, 3);
});

Deno.test("more than one percent page 5xx after 100 live fetches stops", async () => {
  const page = createPageProvider({
    ...defaults,
    rawPage: (id) =>
      id === 601 || id === 700
        ? Promise.reject(new PageServerError(id, 500))
        : Promise.resolve(answer),
  });
  for (let id = 601; id < 700; id++) await page.provider(id);
  const error = await assertRejects(
    () => page.provider(700),
    PageErrorsError,
  );
  assertEquals(error.pageFetches, 100);
  assertEquals(error.pageErrors, 2);
});

Deno.test("a cached success does not reset consecutive live 5xx", async () => {
  const page = createPageProvider({
    ...defaults,
    pageCached: (id) => Promise.resolve(id === 802),
    rawPage: (id) =>
      id === 802
        ? Promise.resolve(answer)
        : Promise.reject(new PageServerError(id, 502)),
  });
  assertEquals(await page.provider(801), null);
  assertEquals(await page.provider(802), answer);
  assertEquals(await page.provider(803), null);
  const error = await assertRejects(
    () => page.provider(804),
    PageErrorsError,
  );
  assertEquals(error.consecutive, 3);
});

Deno.test("page provider rethrows block errors untouched", async () => {
  const blocked = new PageBlockedError(901, "invented block");
  const page = createPageProvider({
    ...defaults,
    rawPage: () => Promise.reject(blocked),
  });
  const thrown = await assertRejects(() => page.provider(901));
  assertStrictEquals(thrown, blocked);
});

Deno.test("NLI author memo calls once per name and retries rejections", async () => {
  const calls: string[] = [];
  let failures = 0;
  const failure = new Error("invented NLI failure");
  const memo = createNliAuthorMemo((name) => {
    calls.push(name);
    if (name === "Fictional Rejector" && failures++ === 0) {
      return Promise.reject(failure);
    }
    return Promise.resolve({ records: 1, names: ["שם מומצא"] });
  });
  await memo("Fictional Writer");
  await memo("Fictional Writer");
  await assertRejects(() => memo("Fictional Rejector"));
  await memo("Fictional Rejector");
  assertEquals(calls, [
    "Fictional Writer",
    "Fictional Rejector",
    "Fictional Rejector",
  ]);
});
