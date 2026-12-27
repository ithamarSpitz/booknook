/**
 * Operator CLI for the fix page. Reads SUPABASE_URL and
 * SUPABASE_SERVICE_ROLE_KEY from env, or from the file named by
 * BOOKNOOK_ENV_FILE, or (when neither has them) from the Supabase CLI login.
 * The key is never printed.
 *
 * Usage:
 *   deno run --allow-net --allow-env --allow-read --allow-write --allow-run=npx scripts/fix-reports.ts <command> …
 *   (--allow-run is only needed for the Supabase CLI login path; on Windows
 *   use --allow-run=cmd instead.)
 *
 *   list [--status new]
 *   show <id> [--download <dir>]
 *   reply <id> --text "…" [--image f]…
 *   message <id> --text "…" [--image f]…
 *   propose <id> --text "…" --image f [--image f2 …]
 *
 *   --image may repeat, up to 5 per message.
 *   status <id> <status> [--force]
 *
 * Add --json for JSON output. Exit: 0 ok, 1 usage error, 2 API error.
 */
import {
  downloadImages,
  type EnvSource,
  type FetchFn,
  type FileIo,
  listReports,
  makeClient,
  messageImages,
  postMessage,
  postProposal,
  postReply,
  readChat,
  redact,
  resolveConfig,
  setStatus,
} from "./lib/fix-reports.ts";

export interface CliIo {
  out: (line: string) => void;
  err: (line: string) => void;
  fetch?: FetchFn;
  fs?: FileIo;
  env?: EnvSource;
  projectKeys?: () => Promise<{ url: string; serviceKey: string }>;
}

class UsageError extends Error {}

const VALUE_FLAGS = new Set(["status", "download", "text", "image"]);
const BOOL_FLAGS = new Set(["json", "force"]);

function parseArgs(args: string[]) {
  const positional: string[] = [];
  const flags: Record<string, string | true> = {};
  const images: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg.startsWith("--")) {
      const name = arg.slice(2);
      if (VALUE_FLAGS.has(name)) {
        const value = args[++i];
        if (value === undefined) {
          throw new UsageError(`--${name} needs a value`);
        }
        if (name === "image") images.push(value);
        flags[name] = value;
      } else if (BOOL_FLAGS.has(name)) {
        flags[name] = true;
      } else {
        throw new UsageError(`Unknown flag --${name}`);
      }
    } else positional.push(arg);
  }
  return { positional, flags, images };
}

export async function main(args: string[], io: CliIo): Promise<number> {
  let secret: string | undefined;
  try {
    const { positional, flags, images } = parseArgs(args);
    const [command, id, third] = positional;
    const str = (name: string) =>
      typeof flags[name] === "string" ? flags[name] as string : undefined;
    const need = (cond: unknown, msg: string) => {
      if (!cond) throw new UsageError(msg);
    };
    const commands = ["list", "show", "reply", "message", "propose", "status"];
    need(
      command && commands.includes(command),
      `Commands: ${commands.join(", ")}`,
    );
    if (command !== "list") need(id, `${command} needs a report id`);
    if (["reply", "message", "propose"].includes(command)) {
      need(str("text") !== undefined, `${command} needs --text`);
    }
    if (command === "propose") need(images.length, "propose needs --image");
    need(images.length <= 5, "At most 5 --image per message");
    const imageArg = images.length ? images : undefined;
    if (command === "status") need(third, "status needs <id> <status>");

    const client = makeClient(
      await resolveConfig(io.env, { projectKeys: io.projectKeys }),
      io.fetch,
      io.fs,
    );
    secret = client.key;
    const json = flags.json === true;
    const print = (value: unknown, text: string) =>
      io.out(json ? JSON.stringify(value, null, 2) : text);

    if (command === "list") {
      const rows = await listReports(client, { status: str("status") });
      print(
        rows,
        rows.map((r) =>
          `${r.id}  ${r.status}  ${r.kind}  (${r.message_count})  ${r.title}`
        ).join("\n"),
      );
    } else if (command === "show") {
      const chat = await readChat(client, id);
      const files = str("download")
        ? await downloadImages(client, id, str("download")!)
        : [];
      const lines = [
        `${chat.report.id}  ${chat.report.status}  ${chat.report.kind}  ${chat.report.title}`,
      ];
      for (const m of chat.messages) {
        lines.push(
          `[${m.created_at}] ${m.author}/${m.kind}: ${m.body}${
            messageImages(m).map((p) => `  <${p}>`).join("")
          }`,
        );
      }
      for (const f of files) lines.push(`saved ${f}`);
      print({ ...chat, files }, lines.join("\n"));
    } else if (command === "reply") {
      const r = await postReply(client, id, str("text")!, imageArg);
      print(r, `posted ${r.message.id}; status ${r.status}`);
    } else if (command === "message") {
      const m = await postMessage(client, id, str("text")!, imageArg);
      print(m, `posted ${m.id}`);
    } else if (command === "propose") {
      const r = await postProposal(client, id, str("text")!, imageArg);
      print(r, `proposed ${r.message.id}; status ${r.status}`);
    } else {
      const r = await setStatus(client, id, third, {
        force: flags.force === true,
      });
      print(r, `status ${r.from} -> ${r.to}`);
    }
    return 0;
  } catch (error) {
    const message = redact((error as Error)?.message ?? String(error), secret);
    if (error instanceof UsageError) {
      io.err(message);
      return 1;
    }
    io.err(message);
    return 2;
  }
}

if (import.meta.main) {
  const code = await main(Deno.args, {
    out: (l) => console.log(l),
    err: (l) => console.error(l),
  });
  Deno.exit(code);
}
