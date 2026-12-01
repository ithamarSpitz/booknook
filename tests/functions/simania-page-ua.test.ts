import { assertEquals, assertMatch, assertNotMatch } from "jsr:@std/assert@1";
import { proposeLink } from "../../scripts/lib/link-proposal.ts";
import {
  fetchSimaniaPage,
  simaniaPageUrl,
} from "../../scripts/lib/simania-page.ts";
import { SIMANIA_USER_AGENT } from "../../supabase/functions/_shared/simania.ts";

const INVENTED_ID = 4242;

Deno.test("fetchSimaniaPage sends the honest UA to the canonical book URL", async () => {
  const requests: Request[] = [];
  const fakeFetch: typeof fetch = (input, init) => {
    requests.push(new Request(input, init));
    return Promise.resolve(new Response("<html></html>"));
  };

  await fetchSimaniaPage(INVENTED_ID, fakeFetch);

  assertEquals(requests.length, 1);
  assertEquals(requests[0].url, simaniaPageUrl(INVENTED_ID));
  assertMatch(new URL(requests[0].url).pathname, /^\/book\/\d+$/);
  const userAgent = requests[0].headers.get("User-Agent") ?? "";
  assertEquals(userAgent, SIMANIA_USER_AGENT);
  assertNotMatch(userAgent, /Mozilla|Chrome|Safari|AppleWebKit|Gecko|Edg\//);
});

Deno.test("proposeLink default page fetch sends the honest UA", async () => {
  const originalFetch = globalThis.fetch;
  const requests: Request[] = [];
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    requests.push(new Request(input, init));
    return Promise.resolve(
      new Response("<html><title>ספר מומצא | סימניה</title></html>"),
    );
  }) as typeof fetch;
  try {
    const result = await proposeLink({
      simania_id: INVENTED_ID,
      title: "ספר מומצא",
      author: "מחבר מומצא",
    });
    assertEquals(result.reason, "no_original_title");
  } finally {
    globalThis.fetch = originalFetch;
  }

  assertEquals(requests.length, 1);
  assertEquals(new URL(requests[0].url).pathname, `/book/${INVENTED_ID}`);
  const userAgent = requests[0].headers.get("User-Agent") ?? "";
  assertEquals(userAgent, SIMANIA_USER_AGENT);
  assertNotMatch(userAgent, /Mozilla|Chrome|Safari|AppleWebKit|Gecko|Edg\//);
});
