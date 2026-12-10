import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { run } from "../src/cli.js";
import { sniffUpload } from "../src/lib/upload.js";
import { installMockFetch } from "../test-support/mock-fetch.js";
import { captureConsole } from "../test-support/capture-console.js";

// ASOS-873: `sdm studio upload`, `asset`, `timeline`, `dubs`, `sdm credits --balance` and `sdm capabilities`.

const API_KEY = "sdm_live_test0000000000000000000000000000000000";
const AUTH_ARGS = ["--api-key", API_KEY, "--url", "http://localhost:3400"];
const ENV = {
  SDM_CONFIG_PATH: join(tmpdir(), "sdm-cli-test-no-such-dir", ".sdm.json"),
  SMDM_CONFIG_PATH: join(tmpdir(), "sdm-cli-test-no-such-dir", ".smdm.json"),
};
const U = "/api/v1/media/uploads";
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(24, 7)]); // 32 bytes
const MP3 = Buffer.concat([Buffer.from("ID3"), Buffer.alloc(13, 1)]); // 16 bytes
const READY = (over = {}) => ({ id: "as_1", status: "ready", kind: "image", sizeBytes: 32, confirmInStudio: [], ...over });

const routes = (map) => (call) => {
  const r = map[`${call.method} ${call.pathname}`];
  if (!r) return { status: 599, body: { error: `unexpected ${call.method} ${call.pathname}` } };
  return typeof r === "function" ? r(call) : r;
};

async function cli(args, handler) {
  const mock = installMockFetch(handler);
  const cap = captureConsole();
  try {
    const code = await run([...args, ...AUTH_ARGS], { env: ENV });
    return { code, calls: mock.calls, out: cap.logs.join("\n"), err: cap.errors.join("\n") };
  } finally {
    mock.restore();
    cap.restore();
  }
}

async function withTTYAnswers(answers, fn) {
  const original = process.stdin;
  let i = 0;
  let current;
  // Each prompt reads one answer from its own TTY stream; a new one is made once a prompt has read the last.
  const stdin = () => {
    if (!current || current.readableEnded) {
      const input = new PassThrough();
      input.isTTY = true;
      input.end(`${answers[i++] ?? ""}\n`);
      current = input;
    }
    return current;
  };
  Object.defineProperty(process, "stdin", { get: stdin, configurable: true });
  try {
    return await fn();
  } finally {
    Object.defineProperty(process, "stdin", { value: original, configurable: true, writable: true });
  }
}

function withFiles(fn) {
  const dir = mkdtempSync(join(tmpdir(), "sdm-upload-"));
  writeFileSync(join(dir, "shoe.png"), PNG);
  writeFileSync(join(dir, "voice.mp3"), MP3);
  writeFileSync(join(dir, "id_rsa"), "-----BEGIN OPENSSH PRIVATE KEY-----\nabc\n");
  writeFileSync(join(dir, "empty.png"), "");
  return Promise.resolve(fn(dir)).finally(() => rmSync(dir, { recursive: true, force: true }));
}

const paths = (calls) => calls.map((c) => `${c.method} ${c.pathname}`);

test("the file type is read from its bytes, as the server and the MCP read it", () => {
  assert.deepEqual(sniffUpload(PNG), { kind: "image", mime: "image/png" });
  assert.deepEqual(sniffUpload(MP3), { kind: "audio", mime: "audio/mpeg" });
  assert.deepEqual(sniffUpload(Buffer.from([0, 0, 0, 0x18, ...Buffer.from("ftypisom")])), { kind: "video", mime: "video/mp4" });
  assert.equal(sniffUpload(Buffer.from("-----BEGIN OPENSSH PRIVATE KEY-----")), undefined);
});

test("upload (chunked): start, every chunk's bytes, complete with the rights statement only, then the asset", () =>
  withFiles(async (dir) => {
    const r = await cli(["studio", "upload", join(dir, "shoe.png"), "--person", "no", "--rights-confirmed"], routes({
      [`POST ${U}`]: { status: 201, body: { uploadId: "up_1", mode: "chunked", chunkSize: 20, totalChunks: 2 } },
      [`PUT ${U}/up_1/chunks/0`]: { status: 200, body: { received: 1, totalChunks: 2 } },
      [`PUT ${U}/up_1/chunks/1`]: { status: 200, body: { received: 2, totalChunks: 2 } },
      [`POST ${U}/up_1/complete`]: { status: 201, body: READY({ status: "processing" }) },
      "GET /api/v1/media/assets/as_1": { status: 200, body: READY() },
    }));
    assert.equal(r.code, 0, r.err);
    assert.deepEqual(paths(r.calls), [`POST ${U}`, `PUT ${U}/up_1/chunks/0`, `PUT ${U}/up_1/chunks/1`, `POST ${U}/up_1/complete`, "GET /api/v1/media/assets/as_1"]);
    assert.deepEqual(r.calls[0].body, { filename: "shoe.png", size: 32, mime: "image/png", kind: "media" });
    assert.equal(r.calls[1].headers["Content-Type"], "application/octet-stream");
    assert.deepEqual([...r.calls[1].body, ...r.calls[2].body], [...PNG]);
    assert.deepEqual(r.calls[3].body, { declaration: { rightsConfirmed: true, containsPerson: false } });
    assert.match(r.out, /Uploaded shoe\.png: as_1 \(image, 0\.0 MB, ready\)/);
  }));

test("upload (single): one PUT to the storage address with only its signed headers and no API key", () =>
  withFiles(async (dir) => {
    const r = await cli(["studio", "upload", join(dir, "voice.mp3"), "--rights-confirmed", "--json"], routes({
      [`POST ${U}`]: { status: 201, body: { uploadId: "up_2", mode: "single", put: { url: "http://localhost:9000/bucket/k?sig=1", headers: { "content-type": "audio/mpeg", authorization: "x", "x-amz-acl": "private" } } } },
      "PUT /bucket/k": { status: 200, stream: [], headers: { etag: '"e"' } },
      [`POST ${U}/up_2/complete`]: { status: 201, body: READY({ id: "as_2", kind: "audio" }) },
      "GET /api/v1/media/assets/as_2": { status: 200, body: READY({ id: "as_2", kind: "audio" }) },
    }));
    assert.equal(r.code, 0, r.err);
    const put = r.calls[1];
    assert.deepEqual(put.headers, { "content-type": "audio/mpeg", "x-amz-acl": "private" });
    assert.deepEqual([...put.body], [...MP3]);
    assert.deepEqual(r.calls[2].body, { declaration: { rightsConfirmed: true } }, "a sound has no person answer");
    assert.equal(JSON.parse(r.out).id, "as_2");
    assert.doesNotMatch(r.out + r.err, /sig=1|bucket/);
  }));

test("upload (multipart): signs the parts, sends each, and completes with every part's ETag", () =>
  withFiles(async (dir) => {
    let part = 0;
    const r = await cli(["studio", "upload", join(dir, "shoe.png"), "--person", "yes", "--rights-confirmed", "--wait", "0"], routes({
      [`POST ${U}`]: { status: 201, body: { uploadId: "up_3", mode: "multipart", partSize: 16, partCount: 2 } },
      [`POST ${U}/up_3/parts`]: { status: 200, body: { parts: [{ n: 1, url: "https://s.example/p1" }, { n: 2, url: "https://s.example/p2" }] } },
      "PUT /p1": () => ({ status: 200, stream: [], headers: { etag: `"e${++part}"` } }),
      "PUT /p2": () => ({ status: 200, stream: [], headers: { etag: `"e${++part}"` } }),
      [`POST ${U}/up_3/complete`]: { status: 201, body: READY({ id: "as_3", role: "person", confirmInStudio: [{ code: "LIKENESS_CONSENT", text: "Their permission to use their likeness" }] }) },
      "GET /api/v1/media/assets/as_3": { status: 200, body: READY({ id: "as_3", role: "person", confirmInStudio: [{ code: "LIKENESS_CONSENT", text: "Their permission to use their likeness" }] }) },
    }));
    assert.equal(r.code, 0, r.err);
    assert.deepEqual(r.calls[1].body, { partNumbers: [1, 2] });
    assert.deepEqual(r.calls[4].body, { declaration: { rightsConfirmed: true, containsPerson: true }, parts: [{ n: 1, etag: '"e1"' }, { n: 2, etag: '"e2"' }] });
    assert.match(r.out, /Confirm in AI Studio before using it that way: Their permission/);
  }));

test("upload: a failure after the start gives the upload up, and nothing is left holding quota", () =>
  withFiles(async (dir) => {
    const r = await cli(["studio", "upload", join(dir, "voice.mp3"), "--rights-confirmed"], routes({
      [`POST ${U}`]: { status: 201, body: { uploadId: "up_4", mode: "single", put: { url: "http://example.com/k" } } },
      [`DELETE ${U}/up_4`]: { status: 200, body: { ok: true, status: "aborted" } },
    }));
    assert.equal(r.code, 1);
    assert.match(r.err, /not https/);
    assert.deepEqual(paths(r.calls), [`POST ${U}`, `DELETE ${U}/up_4`]);
  }));

test("upload: refusals before any request (not a media file, empty, no rights statement, no person answer)", () =>
  withFiles(async (dir) => {
    const none = () => ({ status: 599, body: {} });
    for (const [args, message] of [
      [[join(dir, "id_rsa"), "--rights-confirmed"], /none of them/],
      [[join(dir, "empty.png"), "--rights-confirmed"], /empty/],
      [[join(dir, "missing.png"), "--rights-confirmed"], /no file/],
      [[join(dir, "shoe.png"), "--person", "no"], /--rights-confirmed/],
      [[join(dir, "shoe.png"), "--rights-confirmed"], /--person yes\|no is required for an image/],
      [[join(dir, "voice.mp3"), "--rights-confirmed", "--person", "no"], /only for an image or a video/],
      [[join(dir, "shoe.png"), "--rights-confirmed", "--person", "maybe"], /yes or no/],
    ]) {
      const r = await cli(["studio", "upload", ...args], none);
      assert.equal(r.code, 2, `${args.join(" ")}: ${r.err}`);
      assert.match(r.err, message);
      assert.equal(r.calls.length, 0, args.join(" "));
    }
  }));

test("upload on a terminal asks for the rights statement and the person answer; a no stops it", () =>
  withFiles(async (dir) => {
    const handler = routes({
      [`POST ${U}`]: { status: 201, body: { uploadId: "up_5", mode: "chunked", chunkSize: 64, totalChunks: 1 } },
      [`PUT ${U}/up_5/chunks/0`]: { status: 200, body: { received: 1, totalChunks: 1 } },
      [`POST ${U}/up_5/complete`]: { status: 201, body: READY({ id: "as_5" }) },
      "GET /api/v1/media/assets/as_5": { status: 200, body: READY({ id: "as_5" }) },
    });
    const yes = await withTTYAnswers(["y", "y"], () => cli(["studio", "upload", join(dir, "shoe.png")], handler));
    assert.equal(yes.code, 0, yes.err);
    assert.deepEqual(yes.calls[2].body, { declaration: { rightsConfirmed: true, containsPerson: true } });
    const no = await withTTYAnswers(["n"], () => cli(["studio", "upload", join(dir, "shoe.png")], handler));
    assert.equal(no.code, 1);
    assert.equal(no.calls.length, 0);
  }));

test("asset, timeline and dubs read their v1 routes", async () => {
  const r = await cli(["studio", "asset", "as_9"], routes({ "GET /api/v1/media/assets/as_9": { status: 200, body: READY({ id: "as_9", status: "processing", kind: "video" }) } }));
  assert.equal(r.code, 0);
  assert.match(r.out, /as_9 \(video, 0\.0 MB, processing\)[\s\S]*Still processing/);
  const tl = await cli(["studio", "timeline", "sr_1", "--json"], routes({ "GET /api/v1/ai-studio/runs/sr_1/timeline": { status: 200, body: { scenes: [{ id: "s1" }] } } }));
  assert.deepEqual(JSON.parse(tl.out), { scenes: [{ id: "s1" }] });
  const dubs = await cli(["studio", "dubs", "sr_1"], routes({ "GET /api/v1/ai-studio/runs/sr_1/dubs": { status: 200, body: { dubs: [{ language: "es", status: "completed", run_id: "sr_2" }] } } }));
  assert.equal(dubs.code, 0);
  assert.match(dubs.out, /es[\s\S]*completed[\s\S]*sr_2/);
});

test("credits --balance and capabilities", async () => {
  const bal = await cli(["credits", "--balance"], routes({
    "GET /api/v1/credits/balance": { status: 200, body: { remaining: 3100, allowanceRemaining: 100, addOnBalance: 3000, limit: 500, used: 400, locked: false } },
  }));
  assert.equal(bal.code, 0);
  assert.match(bal.out, /3100 credits can be spent now\.\nPlan allowance left: 100 of 500; bought packs: 3000\./);
  const caps = await cli(["capabilities"], routes({
    "GET /api/v1/capabilities": { status: 200, body: { version: 1, features: { ai_studio_access: { enabled: true, reason: "on" } } } },
  }));
  assert.equal(caps.code, 0);
  assert.match(caps.out, /ai_studio_access[\s\S]*yes[\s\S]*on/);
});
