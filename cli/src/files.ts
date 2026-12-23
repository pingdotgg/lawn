import { mkdir, open, rm, stat } from "node:fs/promises";
import { basename, extname, join, resolve } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { setTimeout as delay } from "node:timers/promises";
import { type Json, message, number, object, request, text } from "./client";

const CONTENT_TYPES: Record<string, string> = {
  ".mp4": "video/mp4",
  ".m4v": "video/x-m4v",
  ".mov": "video/quicktime",
  ".webm": "video/webm",
  ".mkv": "video/x-matroska",
};

const PART_CONCURRENCY = 4;
const SIGN_BATCH = 20;
const PART_ATTEMPTS = 4;
const PROGRESS_INTERVAL_MS = 5000;

// Quoted for a POSIX shell, so a path with spaces or quotes pastes back as one argument.
const shellQuote = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`;
// Options first, then "--", so a file named "-draft.mp4" is still read as a file.
const resumeCommand = (path: string, video: string) =>
  `lawn upload --resume ${video} -- ${shellQuote(path)}`;

type UploadTarget =
  | { folder: string; team?: string }
  | { newVersionOf: string }
  | { resume: string };
type Part = { partNumber: number; etag: string };

export async function describeFile(path: string) {
  const contentType = CONTENT_TYPES[extname(path).toLowerCase()];
  if (!contentType) throw new Error(`${path}: unsupported format. Use mp4, m4v, mov, webm or mkv.`);
  const info = await stat(path).catch(() => null);
  if (!info?.isFile()) throw new Error(`${path}: no such file.`);
  if (info.size === 0) throw new Error(`${path}: the file is empty.`);
  return { filename: basename(path), fileSize: info.size, contentType };
}

async function put(url: string, body: Blob, contentType?: string) {
  const response = await fetch(url, {
    method: "PUT",
    body,
    headers: contentType ? { "content-type": contentType } : {},
  });
  if (!response.ok) throw new Error(`Storage refused the upload (${response.status}).`);
  return response.headers.get("etag") ?? "";
}

async function putPart(url: string, body: Blob) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      const etag = await put(url, body);
      if (!etag) throw new Error("Storage did not confirm the part.");
      return etag;
    } catch (error) {
      if (attempt === PART_ATTEMPTS) throw error;
      await delay(1000 * 2 ** attempt);
    }
  }
}

function parts(value: unknown): Part[] {
  if (!Array.isArray(value)) return [];
  return value.map((item) => {
    const part = object(item);
    return { partNumber: number(part.partNumber), etag: text(part.etag) };
  });
}

// Storage reports each part's MD5 as its ETag. A part that is already there
// only counts when it matches this file: the local file may have been replaced
// by another export of the same size since the upload was interrupted.
async function matchesLocalFile(file: ReturnType<typeof Bun.file>, part: Part, partSize: number) {
  const offset = (part.partNumber - 1) * partSize;
  const hash = new Bun.CryptoHasher("md5");
  hash.update(await file.slice(offset, offset + partSize).arrayBuffer());
  return hash.digest("hex") === part.etag.replaceAll('"', "").toLowerCase();
}

// The server chose the part size and count, and reports what already arrived.
// The CLI only fills in the gaps.
async function uploadParts(token: string, video: string, path: string, plan: Json) {
  const partSize = number(plan.partSizeBytes);
  const partCount = number(plan.partCount);
  const file = Bun.file(path);

  // Anything that does not match is sent again, which replaces that part.
  const done: Part[] = [];
  for (const part of parts(plan.uploadedParts)) {
    if (await matchesLocalFile(file, part, partSize)) done.push(part);
  }
  const have = new Set(done.map((part) => part.partNumber));
  const missing = Array.from({ length: partCount }, (_, index) => index + 1).filter(
    (partNumber) => !have.has(partNumber),
  );

  let uploaded = done.length;
  let lastReport = 0;
  const report = () => {
    if (Date.now() - lastReport < PROGRESS_INTERVAL_MS) return;
    lastReport = Date.now();
    console.error(JSON.stringify({ video, uploadedParts: uploaded, totalParts: partCount }));
  };

  for (let start = 0; start < missing.length; start += SIGN_BATCH) {
    const batch = missing.slice(start, start + SIGN_BATCH);
    const signed = object(await request("upload-parts", { video, partNumbers: batch }, token));
    const queue = Array.isArray(signed.parts) ? signed.parts.map(object) : [];

    // When one part gives up, the others finish the part they are sending and
    // take no more. Only then is the failure reported, so nothing keeps
    // uploading after the command has said it failed.
    let failure: { error: unknown } | undefined;
    await Promise.all(
      Array.from({ length: Math.min(PART_CONCURRENCY, queue.length) }, async () => {
        for (let next = queue.shift(); next && !failure; next = queue.shift()) {
          const partNumber = number(next.partNumber);
          const offset = (partNumber - 1) * partSize;
          try {
            const etag = await putPart(text(next.url), file.slice(offset, offset + partSize));
            done.push({ partNumber, etag });
            uploaded += 1;
            report();
          } catch (error) {
            failure ??= { error };
          }
        }
      }),
    );
    if (failure) throw failure.error;
  }
  return done.sort((a, b) => a.partNumber - b.partNumber);
}

export async function upload(
  token: string,
  path: string,
  target: UploadTarget,
  details: { title?: string; description?: string } = {},
  onStart?: (started: Json) => void,
) {
  const file = await describeFile(path);
  const started = await request("upload-start", { ...target, ...details, ...file }, token);
  const video = text(started.video);
  const plan = object(started.upload);
  onStart?.(started);

  // Step one: get the bytes into storage, the way the server asked.
  let uploadedParts: Part[] | undefined;
  try {
    switch (plan.strategy) {
      case "single":
        await put(text(plan.url), Bun.file(path), file.contentType);
        break;
      case "multipart":
        uploadedParts = await uploadParts(token, video, path, plan);
        break;
      case "already_uploaded":
        break;
      default:
        throw new Error("Unknown upload strategy. Try lawn self-update.");
    }
  } catch (error) {
    // A multipart upload keeps its finished parts, so the same file can pick up
    // where it stopped. A single PUT has nothing worth keeping.
    if (plan.strategy === "multipart") {
      throw new Error(`${message(error)} Continue with: ${resumeCommand(path, video)}`);
    }
    await request("upload-abort", { video }, token).catch(() => null);
    throw error;
  }

  // Step two: hand it to processing. The bytes have been sent by now, so a
  // failure here usually needs no second upload.
  try {
    return await request(
      "upload-complete",
      { video, ...(uploadedParts ? { parts: uploadedParts } : {}) },
      token,
    );
  } catch (error) {
    // `retry` is always safe to try first: it restarts processing when the
    // file is stored. When it is not (parts never assembled, or the server
    // rolled the upload back), it says so, and resuming sends what is missing.
    const next = `Try: lawn retry ${video}. If it says the upload needs its parts or file again, continue with: ${resumeCommand(path, video)}`;
    throw new Error(`${message(error)} ${next}`);
  }
}

export async function download(
  token: string,
  video: string,
  options: { output?: string; dir?: string },
) {
  if (options.output && options.dir) throw new Error("Choose --output or --dir, not both.");
  const file = await request("download", { video }, token);
  const directory = resolve(options.dir ?? ".");
  // The filename comes from a video title: keep it inside the chosen directory.
  const path = options.output
    ? resolve(options.output)
    : join(directory, basename(text(file.filename)));
  if (!options.output) await mkdir(directory, { recursive: true });

  // Claim the path first. "wx" refuses to replace an existing file, and from
  // here on the file is known to be ours, so cleaning up can never remove
  // something that was already there.
  const handle = await open(path, "wx").catch((error: unknown) => {
    const exists = error instanceof Error && "code" in error && error.code === "EEXIST";
    throw exists ? new Error(`${path} exists. Choose another --output or --dir.`) : error;
  });

  try {
    const response = await fetch(text(file.url)).catch(() => {
      throw new Error("Could not reach storage to download the file. Check your connection.");
    });
    if (!response.ok || !response.body) throw new Error(`Download failed (${response.status}).`);
    const destination = handle.createWriteStream();
    await pipeline(Readable.fromWeb(response.body), destination);
    return { video, path, bytes: destination.bytesWritten };
  } catch (error) {
    await handle.close().catch(() => null);
    await rm(path, { force: true });
    throw error;
  }
}
