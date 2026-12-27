/**
 * Operator helpers for the fix page. Plain `fetch` against PostgREST and the
 * Storage REST API with the service-role key. `fetch` is injected so tests
 * never touch the network. The key is never logged and is redacted from every
 * thrown error.
 */

export const FIX_STATUSES = [
  "new",
  "explained",
  "proposed",
  "commented",
  "approved",
  "in_progress",
  "done",
] as const;
export type FixStatus = typeof FIX_STATUSES[number];

export const STATUS_LABELS: Record<FixStatus, string> = {
  new: "חדש",
  explained: "הוסבר",
  proposed: "הוצעה הצעה",
  commented: "התקבלה הערה",
  approved: "אושר",
  in_progress: "בטיפול",
  done: "בוצע",
};

export const ALLOWED_TRANSITIONS: Record<FixStatus, FixStatus[]> = {
  new: ["explained", "proposed"],
  explained: ["proposed", "in_progress", "done"],
  proposed: ["explained", "in_progress"],
  commented: ["proposed", "explained", "in_progress", "done"],
  approved: ["in_progress", "done"],
  in_progress: ["done", "proposed"],
  done: [],
};

export const FIX_BUCKET = "fix-images";
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const IMAGE_TYPES: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
};

import { projectKeys as defaultProjectKeys } from "./operator-session.ts";

export type FetchFn = typeof fetch;

export interface FileIo {
  readFile(path: string): Promise<Uint8Array>;
  writeFile(path: string, bytes: Uint8Array): Promise<void>;
  mkdir(path: string): Promise<void>;
}

const denoFileIo: FileIo = {
  readFile: (path) => Deno.readFile(path),
  writeFile: (path, bytes) => Deno.writeFile(path, bytes),
  mkdir: (path) => Deno.mkdir(path, { recursive: true }),
};

export interface FixClient {
  url: string;
  key: string;
  fetch: FetchFn;
  fs: FileIo;
}

export interface FixReport {
  id: string;
  user_id: string;
  kind: string;
  title: string;
  status: FixStatus;
  created_at: string;
  updated_at: string;
  last_operator_at: string | null;
  user_seen_at: string | null;
}

export interface FixMessage {
  id: string;
  report_id: string;
  author: "user" | "operator";
  kind: "message" | "proposal" | "approval" | "status";
  body: string;
  image_path: string | null;
  image_paths?: string[] | null;
  created_at: string;
}

export const MAX_IMAGES = 5;

/** Every image path of a message: `image_paths` if set, else `[image_path]`. */
export function messageImages(
  message: Pick<FixMessage, "image_path" | "image_paths">,
): string[] {
  if (message.image_paths?.length) return message.image_paths;
  return message.image_path ? [message.image_path] : [];
}

export type ReportListRow = FixReport & { message_count: number };

export function redact(message: string, secret: string | undefined): string {
  if (!secret) return message;
  return message.split(secret).join("[redacted]");
}

/** Throw an error whose message never contains the key. */
function fail(client: { key: string }, message: string): never {
  throw new Error(redact(message, client.key));
}

function parseEnvValue(raw: string): string {
  const value = raw.trim();
  if (
    value.length >= 2 &&
    ((value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'")))
  ) {
    return value.slice(1, -1);
  }
  return value;
}

export function readEnvFile(path: string): Record<string, string> {
  const values: Record<string, string> = {};
  const text = Deno.readTextFileSync(path);
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const equals = trimmed.indexOf("=");
    if (equals < 1) continue;
    const key = trimmed.slice(0, equals).trim();
    if (!key) continue;
    values[key] = parseEnvValue(trimmed.slice(equals + 1));
  }
  return values;
}

export interface EnvSource {
  get(name: string): string | undefined;
}

/** Read config from env, falling back to the file named by BOOKNOOK_ENV_FILE. */
export function loadConfig(
  env: EnvSource = Deno.env,
  readFile: (path: string) => Record<string, string> = readEnvFile,
): { url: string; key: string } {
  let url = env.get("SUPABASE_URL")?.trim() ?? "";
  let key = env.get("SUPABASE_SERVICE_ROLE_KEY")?.trim() ?? "";
  if (!url || !key) {
    const file = env.get("BOOKNOOK_ENV_FILE")?.trim();
    if (file) {
      let values: Record<string, string> = {};
      try {
        values = readFile(file);
      } catch {
        throw new Error("BOOKNOOK_ENV_FILE could not be read");
      }
      url = url || (values.SUPABASE_URL ?? "").trim();
      key = key || (values.SUPABASE_SERVICE_ROLE_KEY ?? "").trim();
    }
  }
  if (!url) throw new Error("SUPABASE_URL is missing");
  if (!key) throw new Error("SUPABASE_SERVICE_ROLE_KEY is missing");
  return { url: url.replace(/\/+$/, ""), key };
}

/**
 * Like loadConfig, but when neither value is in env or the env file, fall back
 * to the Supabase CLI login (projectKeys). Errors never contain a key.
 */
export async function resolveConfig(
  env: EnvSource = Deno.env,
  deps: {
    readFile?: (path: string) => Record<string, string>;
    projectKeys?: () => Promise<{ url: string; serviceKey: string }>;
  } = {},
): Promise<{ url: string; key: string }> {
  const readFile = deps.readFile ?? readEnvFile;
  let url = env.get("SUPABASE_URL")?.trim() ?? "";
  let key = env.get("SUPABASE_SERVICE_ROLE_KEY")?.trim() ?? "";
  if (!url || !key) {
    const file = env.get("BOOKNOOK_ENV_FILE")?.trim();
    if (file) {
      let values: Record<string, string> = {};
      try {
        values = readFile(file);
      } catch {
        throw new Error("BOOKNOOK_ENV_FILE could not be read");
      }
      url = url || (values.SUPABASE_URL ?? "").trim();
      key = key || (values.SUPABASE_SERVICE_ROLE_KEY ?? "").trim();
    }
  }
  if (url || key) return loadConfig(env, readFile);
  const fetchKeys = deps.projectKeys ?? defaultProjectKeys;
  let keys: { url: string; serviceKey: string };
  try {
    keys = await fetchKeys();
  } catch (error) {
    throw new Error(
      redact((error as Error)?.message ?? String(error), undefined),
    );
  }
  const serviceKey = (keys.serviceKey ?? "").trim();
  const base = (keys.url ?? "").trim();
  if (!base) throw new Error("SUPABASE_URL is missing");
  if (!serviceKey) throw new Error("SUPABASE_SERVICE_ROLE_KEY is missing");
  return { url: base.replace(/\/+$/, ""), key: serviceKey };
}

export function makeClient(
  config: { url: string; key: string },
  fetchFn: FetchFn = fetch,
  fs: FileIo = denoFileIo,
): FixClient {
  return { url: config.url, key: config.key, fetch: fetchFn, fs };
}

function authHeaders(client: FixClient): Record<string, string> {
  return {
    apikey: client.key,
    Authorization: `Bearer ${client.key}`,
  };
}

async function call(
  client: FixClient,
  url: string,
  init: RequestInit & { headers?: Record<string, string> } = {},
): Promise<Response> {
  let res: Response;
  try {
    res = await client.fetch(url, {
      ...init,
      headers: { ...authHeaders(client), ...(init.headers ?? {}) },
    });
  } catch (error) {
    fail(client, `Request failed: ${(error as Error)?.message ?? error}`);
  }
  if (!res.ok) {
    let detail = "";
    try {
      detail = await res.text();
    } catch {
      // ignore
    }
    fail(client, `API error ${res.status}: ${detail}`.trim());
  }
  return res;
}

async function rest<T>(
  client: FixClient,
  path: string,
  init: RequestInit & { headers?: Record<string, string> } = {},
): Promise<T> {
  const res = await call(client, `${client.url}/rest/v1/${path}`, init);
  const text = await res.text();
  return (text ? JSON.parse(text) : null) as T;
}

function enc(value: string): string {
  return encodeURIComponent(value);
}

function assertStatus(client: FixClient, status: string): FixStatus {
  if (!(FIX_STATUSES as readonly string[]).includes(status)) {
    fail(
      client,
      `Unknown status "${status}". Valid: ${FIX_STATUSES.join(", ")}`,
    );
  }
  return status as FixStatus;
}

export async function listReports(
  client: FixClient,
  opts: { status?: string } = {},
): Promise<ReportListRow[]> {
  let query = "select=*,fix_messages(count)&order=created_at.desc";
  if (opts.status) {
    query += `&status=eq.${enc(assertStatus(client, opts.status))}`;
  }
  const rows = await rest<
    Array<FixReport & { fix_messages?: Array<{ count: number }> }>
  >(client, `fix_reports?${query}`);
  return rows.map(({ fix_messages, ...row }) => ({
    ...row,
    message_count: fix_messages?.[0]?.count ?? 0,
  }));
}

async function getReport(client: FixClient, reportId: string) {
  const rows = await rest<FixReport[]>(
    client,
    `fix_reports?select=*&id=eq.${enc(reportId)}`,
  );
  if (!rows?.length) fail(client, `Report ${reportId} not found`);
  return rows[0];
}

export async function readChat(
  client: FixClient,
  reportId: string,
): Promise<{ report: FixReport; messages: FixMessage[] }> {
  const report = await getReport(client, reportId);
  const messages = await rest<FixMessage[]>(
    client,
    `fix_messages?select=*&report_id=eq.${enc(reportId)}&order=created_at.asc`,
  );
  return { report, messages };
}

function storagePath(imagePath: string): string {
  return imagePath.split("/").map(enc).join("/");
}

export async function downloadImages(
  client: FixClient,
  reportId: string,
  dir: string,
): Promise<string[]> {
  const { messages } = await readChat(client, reportId);
  const saved: string[] = [];
  const target = `${dir}/${reportId}`;
  for (const message of messages) {
    for (const imagePath of messageImages(message)) {
      const res = await call(
        client,
        `${client.url}/storage/v1/object/${FIX_BUCKET}/${
          storagePath(imagePath)
        }`,
      );
      const bytes = new Uint8Array(await res.arrayBuffer());
      const file = imagePath.split("/").pop() ?? message.id;
      await client.fs.mkdir(target);
      const path = `${target}/${file}`;
      await client.fs.writeFile(path, bytes);
      saved.push(path);
    }
  }
  return saved;
}

interface CheckedImage {
  ext: string;
  contentType: string;
  bytes: Uint8Array;
}

/** Read and validate one image file (type and size) without any request. */
async function checkImage(
  client: FixClient,
  imageFile: string,
): Promise<CheckedImage> {
  const ext = (imageFile.split(".").pop() ?? "").toLowerCase();
  const contentType = IMAGE_TYPES[ext];
  if (!contentType) fail(client, "Image must be png, jpeg or webp");
  let bytes: Uint8Array;
  try {
    bytes = await client.fs.readFile(imageFile);
  } catch {
    fail(client, `Image file could not be read: ${imageFile}`);
  }
  if (bytes.length > MAX_IMAGE_BYTES) fail(client, "Image is larger than 5 MB");
  return { ext, contentType, bytes };
}

/** Normalise `imageFiles` to a list and validate all of it before any request. */
async function checkImages(
  client: FixClient,
  imageFiles: string | string[] | undefined,
): Promise<CheckedImage[]> {
  const files = imageFiles === undefined
    ? []
    : Array.isArray(imageFiles)
    ? imageFiles
    : [imageFiles];
  if (files.length > MAX_IMAGES) {
    fail(client, `At most ${MAX_IMAGES} images per message`);
  }
  const checked: CheckedImage[] = [];
  for (const file of files) checked.push(await checkImage(client, file));
  return checked;
}

async function uploadImage(
  client: FixClient,
  report: FixReport,
  { ext, contentType, bytes }: CheckedImage,
): Promise<string> {
  const path = `${report.user_id}/${report.id}/${crypto.randomUUID()}.${
    ext === "jpg" ? "jpeg" : ext
  }`;
  await call(
    client,
    `${client.url}/storage/v1/object/${FIX_BUCKET}/${storagePath(path)}`,
    {
      method: "POST",
      headers: { "Content-Type": contentType },
      body: new Blob([bytes as BlobPart], { type: contentType }),
    },
  );
  return path;
}

async function insertMessage(
  client: FixClient,
  reportId: string,
  kind: FixMessage["kind"],
  body: string,
  imagePaths: string[] = [],
): Promise<FixMessage> {
  const rows = await rest<FixMessage[]>(client, "fix_messages", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Prefer: "return=representation",
    },
    body: JSON.stringify({
      report_id: reportId,
      author: "operator",
      kind,
      body,
      image_path: imagePaths[0] ?? null,
      ...(imagePaths.length ? { image_paths: imagePaths } : {}),
    }),
  });
  return rows[0];
}

async function patchStatus(
  client: FixClient,
  reportId: string,
  status: FixStatus,
): Promise<void> {
  await rest(client, `fix_reports?id=eq.${enc(reportId)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ status }),
  });
}

async function send(
  client: FixClient,
  report: FixReport,
  kind: FixMessage["kind"],
  text: string,
  checked: CheckedImage[],
): Promise<FixMessage> {
  if (!text.trim() && !checked.length) {
    fail(client, "A text or an image is required");
  }
  const paths: string[] = [];
  for (const image of checked) {
    paths.push(await uploadImage(client, report, image));
  }
  return await insertMessage(client, report.id, kind, text, paths);
}

export async function postMessage(
  client: FixClient,
  reportId: string,
  text: string,
  imageFile?: string | string[],
): Promise<FixMessage> {
  const checked = await checkImages(client, imageFile);
  const report = await getReport(client, reportId);
  return await send(client, report, "message", text, checked);
}

export async function postReply(
  client: FixClient,
  reportId: string,
  text: string,
  imageFile?: string | string[],
): Promise<{ message: FixMessage; status: FixStatus }> {
  const checked = await checkImages(client, imageFile);
  const report = await getReport(client, reportId);
  const message = await send(client, report, "message", text, checked);
  let status = report.status;
  if (status === "new") {
    status = "explained";
    await patchStatus(client, reportId, status);
  }
  return { message, status };
}

export async function postProposal(
  client: FixClient,
  reportId: string,
  text: string,
  imageFile?: string | string[],
): Promise<{ message: FixMessage; status: FixStatus }> {
  if (!imageFile || (Array.isArray(imageFile) && !imageFile.length)) {
    fail(client, "A proposal requires an image");
  }
  const checked = await checkImages(client, imageFile);
  const report = await getReport(client, reportId);
  const message = await send(client, report, "proposal", text, checked);
  if (report.status !== "proposed") {
    await patchStatus(client, reportId, "proposed");
  }
  return { message, status: "proposed" };
}

export async function setStatus(
  client: FixClient,
  reportId: string,
  status: string,
  opts: { force?: boolean } = {},
): Promise<{ from: FixStatus; to: FixStatus }> {
  const to = assertStatus(client, status);
  const report = await getReport(client, reportId);
  if (!opts.force && !ALLOWED_TRANSITIONS[report.status].includes(to)) {
    fail(
      client,
      `Transition ${report.status} -> ${to} is not allowed (use --force)`,
    );
  }
  await patchStatus(client, reportId, to);
  await insertMessage(client, reportId, "status", STATUS_LABELS[to], []);
  return { from: report.status, to };
}
