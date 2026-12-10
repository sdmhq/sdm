/**
 * ASOS-873: one local file into the workspace library for AI Studio, as the MCP's `studio_upload` does it
 * (packages/mcp/src/studio.ts, ASOS-850; RFC-0016 §9). Keep the two in step: the same type check from the bytes, the
 * same size caps, the same three server modes, and a complete that sends the rights statement and nothing else.
 *
 * - Every local check (a regular, non-empty file; its type from its first bytes; the size cap) runs before any request.
 *   Only images, videos and sounds pass, so a file such as a private key can never be sent.
 * - The bytes go the way the server's start answer says: `chunked` through the API, or `single` / `multipart` straight
 *   to a presigned storage address. Those addresses get no API key, only the signed headers, must be https (http only
 *   for a local server), and are never printed.
 * - Complete sends `{rightsConfirmed: true, containsPerson}` only. A key never records likeness or own-video consent
 *   (RFC-0016 R2): the person gives it in AI Studio, and the asset says so (`confirmInStudio`).
 * - An upload that fails after it started is given up (DELETE), so it holds none of the workspace's quota.
 */

import { open, stat } from "node:fs/promises";
import path from "node:path";
import { ApiError, UsageError } from "./http.js";
import { encodeIdSegment } from "./ids.js";

export const UPLOADS = "/api/v1/media/uploads";
const MB = 1024 * 1024;
/** The server's caps per type (app/src/lib/media/limits.ts); the server checks them again from the bytes. */
export const UPLOAD_LIMITS = { image: 20 * MB, video: 300 * MB, audio: 40 * MB };
/** One chunk or part may take this long to send. */
const TRANSFER_TIMEOUT_MS = 5 * 60_000;
const SEND_ATTEMPTS = 3;
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);
/** The only headers passed on to a presigned storage URL (the server signs content-type). Never Authorization. */
const STORAGE_HEADER = /^(content-type|content-md5|x-amz-[a-z0-9-]+)$/i;

/** A refusal of the upload itself (not a usage mistake): exit code 1, and nothing was saved. */
export class UploadError extends Error {
  constructor(message, status) {
    super(message);
    this.name = "UploadError";
    this.status = status;
  }
}

const latin1 = (b, at, n) => Buffer.from(b.subarray(at, at + n)).toString("latin1");
const startsWith = (b, sig) => b.length >= sig.length && sig.every((x, i) => b[i] === x);

/**
 * A file's type from its first bytes, the way the server reads it (app/src/lib/media/sniff.ts, and the MCP's
 * sniffUpload): `{kind: "image"|"video"|"audio", mime}`, or undefined for anything AI Studio does not take.
 */
export function sniffUpload(b) {
  if (startsWith(b, [0xff, 0xd8, 0xff])) return { kind: "image", mime: "image/jpeg" };
  if (startsWith(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return { kind: "image", mime: "image/png" };
  if (["GIF87a", "GIF89a"].includes(latin1(b, 0, 6))) return { kind: "image", mime: "image/gif" };
  if (latin1(b, 0, 4) === "RIFF" && latin1(b, 8, 4) === "WEBP") return { kind: "image", mime: "image/webp" };
  if (latin1(b, 0, 4) === "RIFF" && latin1(b, 8, 4) === "WAVE") return { kind: "audio", mime: "audio/wav" };
  if (b.length >= 12 && latin1(b, 4, 4) === "ftyp") {
    const brand = latin1(b, 8, 4);
    if (brand === "M4A " || brand === "M4B ") return { kind: "audio", mime: "audio/mp4" };
    return { kind: "video", mime: brand === "qt  " ? "video/quicktime" : "video/mp4" };
  }
  if (startsWith(b, [0x1a, 0x45, 0xdf, 0xa3])) return { kind: "video", mime: "video/webm" };
  if (latin1(b, 0, 3) === "ID3" || (b.length >= 4 && b[0] === 0xff && (b[1] & 0xe0) === 0xe0)) return { kind: "audio", mime: "audio/mpeg" };
  return undefined;
}

/** `length` bytes of `file` from `offset`, or a refusal when the file got shorter meanwhile. */
async function readAt(file, offset, length) {
  const buf = Buffer.alloc(length);
  let got = 0;
  while (got < length) {
    const { bytesRead } = await file.read(buf, got, length - got, offset + got);
    if (bytesRead === 0) throw new UploadError("The file got shorter while it was being sent. Nothing was saved; try again.");
    got += bytesRead;
  }
  return buf;
}

/** The file to upload, opened, with its size, name and type, or a refusal before any request. */
export async function openUpload(filePath) {
  if (typeof filePath !== "string" || !filePath.trim() || filePath.includes("\0")) throw new UsageError("Name the file to upload.");
  let st;
  try {
    st = await stat(filePath);
  } catch (err) {
    if (err?.code === "ENOENT" || err?.code === "ENOTDIR") throw new UsageError(`There is no file ${JSON.stringify(path.basename(filePath))} there.`);
    throw err;
  }
  if (!st.isFile()) throw new UsageError("That is not a regular file.");
  if (st.size <= 0) throw new UsageError("That file is empty.");
  const file = await open(filePath, "r");
  try {
    const type = sniffUpload(await readAt(file, 0, Math.min(64, st.size)));
    if (!type) {
      throw new UsageError(
        "AI Studio takes an image (JPEG, PNG, WebP, GIF), a video (MP4, MOV, WebM) or a sound (MP3, M4A, WAV), judged by " +
          "the file's bytes. This file is none of them. Nothing was sent.",
      );
    }
    const cap = UPLOAD_LIMITS[type.kind];
    if (st.size > cap) {
      throw new UsageError(`This ${type.kind} is ${(st.size / MB).toFixed(1)} MB; AI Studio takes at most ${cap / MB} MB. Nothing was sent.`);
    }
    return { file, size: st.size, name: path.basename(filePath), type };
  } catch (err) {
    await file.close().catch(() => undefined);
    throw err;
  }
}

/** A presigned storage address, refused unless it is https (http only for a local server). Never shown. */
function storageUrl(raw) {
  let u;
  try {
    u = new URL(String(raw));
  } catch {
    throw new UploadError("The server sent no valid upload address. Nothing was saved; try again.");
  }
  if (u.protocol !== "https:" && !(u.protocol === "http:" && LOCAL_HOSTS.has(u.hostname))) {
    throw new UploadError("The server sent an upload address that is not https, so the file was not sent. Nothing was saved.");
  }
  return u.toString();
}

/** PUT `bytes` to a presigned storage URL: no API key, only the signed headers. Returns the ETag ("" when none). */
async function putToStorage(url, bytes, headers) {
  const signed = {};
  for (const [k, v] of Object.entries(headers ?? {})) if (typeof v === "string" && STORAGE_HEADER.test(k)) signed[k] = v;
  const res = await fetch(url, { method: "PUT", headers: signed, body: bytes, signal: AbortSignal.timeout(TRANSFER_TIMEOUT_MS) });
  await res.body?.cancel().catch(() => undefined);
  if (!res.ok) throw new UploadError(`The storage refused the file (HTTP ${res.status}). Nothing was saved; try again.`, res.status);
  return res.headers?.get?.("etag") ?? "";
}

/** `send`, again after a pause when it failed for a reason that may pass (the network, a 5xx, 408 or 429), at most 3 times. */
async function retrying(send, delayMs) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await send();
    } catch (err) {
      const status = err instanceof UploadError || err instanceof ApiError ? err.status : undefined;
      const passing = status === undefined ? !(err instanceof UploadError || err instanceof UsageError) : status >= 500 || status === 408 || status === 429;
      if (!passing || attempt >= SEND_ATTEMPTS) throw err;
      await new Promise((r) => setTimeout(r, delayMs * attempt));
    }
  }
}

const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
const unknownAnswer = () => new UploadError("The server answered the upload in a way this CLI does not know. Nothing was saved; update @sdmhq/cli.");

/** The bytes, the way the start answer says. Returns the parts of a multipart upload. */
async function sendFile(ctx, file, size, start, upload, delayMs) {
  if (start.mode === "chunked") {
    const chunk = num(start.chunkSize);
    const total = num(start.totalChunks);
    if (!chunk || chunk <= 0 || total !== Math.max(1, Math.ceil(size / chunk))) throw unknownAnswer();
    for (let i = 0; i < total; i++) {
      const bytes = await readAt(file, i * chunk, Math.min(chunk, size - i * chunk));
      await retrying(() => ctx.api("PUT", `${UPLOADS}/${upload}/chunks/${i}`, { bytes }), delayMs);
    }
    return undefined;
  }
  if (start.mode === "single") {
    const put = start.put && typeof start.put === "object" ? start.put : {};
    const url = storageUrl(put.url);
    const bytes = await readAt(file, 0, size);
    await retrying(() => putToStorage(url, bytes, put.headers), delayMs);
    return undefined;
  }
  if (start.mode === "multipart") {
    const partSize = num(start.partSize);
    const count = num(start.partCount);
    if (!partSize || partSize <= 0 || count !== Math.ceil(size / partSize)) throw unknownAnswer();
    const parts = [];
    for (let first = 1; first <= count; first += 100) {
      const numbers = Array.from({ length: Math.min(100, count - first + 1) }, (_, i) => first + i);
      const signed = await ctx.api("POST", `${UPLOADS}/${upload}/parts`, { body: { partNumbers: numbers } });
      const urls = new Map((Array.isArray(signed?.parts) ? signed.parts : []).map((p) => [num(p?.n), p?.url]));
      for (const n of numbers) {
        const url = storageUrl(urls.get(n));
        const offset = (n - 1) * partSize;
        const bytes = await readAt(file, offset, Math.min(partSize, size - offset));
        const etag = await retrying(() => putToStorage(url, bytes, {}), delayMs);
        if (!etag) throw new UploadError(`The storage confirmed no part ${n} (no ETag). Nothing was saved; try again.`);
        parts.push({ n, etag });
      }
    }
    return parts;
  }
  throw unknownAnswer();
}

/** One asset's view, waiting up to `waitS` seconds while it is processing. */
export async function assetView(ctx, assetId, { waitS = 0, pollMs = 2000 } = {}) {
  const p = `/api/v1/media/assets/${encodeIdSegment(assetId)}`;
  const deadline = Date.now() + waitS * 1000;
  for (;;) {
    const view = await ctx.api("GET", p);
    if (view?.status !== "processing" || Date.now() >= deadline) return view;
    await new Promise((r) => setTimeout(r, Math.min(pollMs, Math.max(0, deadline - Date.now()))));
  }
}

/**
 * Upload an opened file (`openUpload`): start, the bytes, complete with the rights statement. `containsPerson` is the
 * person's answer for an image or a video, and must be undefined for a sound. Returns the asset's view.
 */
export async function uploadOpened(ctx, { file, size, name, type }, { containsPerson, waitS = 30, retryDelayMs = 1000, pollMs } = {}) {
  const start = await ctx.api("POST", UPLOADS, { body: { filename: name, size, mime: type.mime, kind: type.kind === "audio" ? "audio" : "media" } });
  if (typeof start?.uploadId !== "string" || !start.uploadId) throw new UploadError("The server did not start the upload. Nothing was saved; try again.");
  const upload = encodeIdSegment(start.uploadId);
  let asset;
  try {
    const parts = await sendFile(ctx, file, size, start, upload, retryDelayMs);
    const declaration = type.kind === "audio" ? { rightsConfirmed: true } : { rightsConfirmed: true, containsPerson };
    asset = await ctx.api("POST", `${UPLOADS}/${upload}/complete`, { body: { declaration, ...(parts ? { parts } : {}) } });
  } catch (err) {
    await ctx.api("DELETE", `${UPLOADS}/${upload}`).catch(() => undefined);
    throw err;
  }
  if (typeof asset?.id !== "string") throw new UploadError("The server sent no asset id for the upload. Check the library in Studio before uploading again.");
  return assetView(ctx, asset.id, { waitS, pollMs });
}
