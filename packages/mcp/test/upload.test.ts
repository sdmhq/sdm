/**
 * ASOS-850 (RFC-0016 §9 R1-R3): studio_upload and studio_get_asset against a mocked v1 API and a mocked storage (one local
 * HTTP server). The file is read only inside SDM_UPLOAD_DIR; the three ways the server can take the bytes (chunks through the
 * API, one presigned PUT, presigned parts) all arrive whole; the storage never gets the API key; complete carries the
 * rights declaration and never a consent field.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, symlink, truncate, writeFile } from "node:fs/promises";
import { createServer, type IncomingHttpHeaders, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";

import { ApiClient } from "../src/client.ts";
import { STUDIO_TOOLS, StudioSession, StudioToolError, sniffUpload, type StudioOptions } from "../src/studio.ts";

type Seen = { method: string; path: string; headers: IncomingHttpHeaders; raw: Buffer; body: unknown };
type Handler = (req: Seen, res: ServerResponse, base: string) => void;

const CAPS_ON = { version: 1, features: { ai_studio_access: { enabled: true, reason: "on" } } };
const U = "/api/v1/media/uploads";

function json(res: ServerResponse, body: unknown, status = 200, headers: Record<string, string> = {}): void {
  res.statusCode = status;
  res.setHeader("content-type", "application/json");
  for (const [k, v] of Object.entries(headers)) res.setHeader(k, v);
  res.end(JSON.stringify(body));
}

async function withApi(
  routes: Record<string, Handler>,
  fn: (t: { seen: Seen[]; studio: (o?: StudioOptions) => StudioSession; base: string }) => Promise<void>,
): Promise<void> {
  const seen: Seen[] = [];
  const all: Record<string, Handler> = { "GET /api/v1/capabilities": (_q, res) => json(res, CAPS_ON), ...routes };
  let base = "";
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const url = new URL(req.url ?? "/", "http://x");
      const raw = Buffer.concat(chunks);
      const isJson = (req.headers["content-type"] ?? "").startsWith("application/json");
      const entry: Seen = { method: req.method ?? "", path: url.pathname, headers: req.headers, raw, body: isJson && raw.length ? JSON.parse(raw.toString("utf8")) : undefined };
      seen.push(entry);
      const route = all[`${req.method} ${url.pathname}`];
      if (!route) return json(res, { error: `no mock route for ${req.method} ${url.pathname}` }, 404);
      route(entry, res, base);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  base = `http://127.0.0.1:${port}`;
  const client = new ApiClient({ apiKey: "sdm_live_secret_key", baseUrl: base });
  try {
    await fn({ seen, base, studio: (o = {}) => new StudioSession(client, { pollIntervalMs: 10, retryDelayMs: 1, ...o }) });
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

async function refused(p: Promise<unknown>, pattern: RegExp): Promise<void> {
  await assert.rejects(p, (err: unknown) => {
    assert.ok(err instanceof StudioToolError, `expected a StudioToolError, got ${String(err)}`);
    assert.match(err.message, pattern);
    return true;
  });
}

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from("0123456789abcdefghijklmnopqrstuvwxyz")]);
const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]), Buffer.alloc(40, 7)]);
const WAV = Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(4), Buffer.from("WAVE"), Buffer.alloc(30, 3)]);

/** A fresh upload folder with a few files, and a folder outside it. */
async function folders() {
  const tmp = await realpath(await mkdtemp(path.join(os.tmpdir(), "sdm-upload-")));
  const dir = path.join(tmp, "uploads");
  const outside = path.join(tmp, "outside");
  await mkdir(path.join(dir, "shoot"), { recursive: true });
  await mkdir(outside);
  await writeFile(path.join(dir, "shoot", "product.png"), PNG);
  await writeFile(path.join(dir, "clip.mp4"), MP4);
  await writeFile(path.join(dir, "voice.wav"), WAV);
  await writeFile(path.join(dir, "notes.txt"), "just some text, not media");
  await writeFile(path.join(outside, "secret.png"), PNG);
  await symlink(path.join(outside, "secret.png"), path.join(dir, "link-out.png"));
  await symlink(outside, path.join(dir, "dir-out"));
  await symlink(path.join(dir, "shoot", "product.png"), path.join(dir, "link-in.png"));
  return { tmp, dir, outside, cleanup: () => rm(tmp, { recursive: true, force: true }) };
}

const READY = (id = "as_1", extra: Record<string, unknown> = {}) => ({ id, status: "ready", kind: "image", mimeType: "image/png", sizeBytes: PNG.length, uploadRightsConfirmed: true, containsPerson: false, confirmInStudio: [], ...extra });
const uploadCalls = (seen: Seen[]) => seen.filter((s) => s.path.startsWith(U) || s.path.startsWith("/storage") || s.path.startsWith("/api/v1/media/assets"));

/** A chunked server: chunk size `chunk`, the chunks reassembled into `got`. */
function chunkedRoutes(chunk: number, got: Map<number, Buffer>, size: number, asset: () => unknown = () => READY()): Record<string, Handler> {
  return {
    [`POST ${U}`]: (_q, res) => json(res, { uploadId: "up_1", mode: "chunked", chunkSize: chunk, totalChunks: Math.ceil(size / chunk) }, 201),
    ...Object.fromEntries(
      Array.from({ length: Math.ceil(size / chunk) }, (_, i) => [
        `PUT ${U}/up_1/chunks/${i}`,
        ((q, res) => {
          got.set(i, q.raw);
          json(res, { received: got.size, totalChunks: Math.ceil(size / chunk) });
        }) as Handler,
      ]),
    ),
    [`POST ${U}/up_1/complete`]: (_q, res) => json(res, { id: "as_1", status: "ready", kind: "image" }, 201),
    "GET /api/v1/media/assets/as_1": (_q, res) => json(res, asset()),
  };
}

// ---------------------------------------------------------------------------

test("studio_upload and studio_get_asset are listed: free, the folder rule, and never a consent", () => {
  const byName = new Map(STUDIO_TOOLS.map((t) => [t.name, t]));
  const upload = byName.get("studio_upload")!;
  assert.ok(upload, "studio_upload is a studio tool");
  assert.match(upload.description, /FREE/);
  assert.match(upload.description, /SDM_UPLOAD_DIR/);
  assert.match(upload.description, /NEVER declares likeness consent/);
  assert.match(upload.description, /Never answer these yourself/);
  const props = upload.inputSchema.properties as Record<string, { const?: unknown }>;
  assert.equal(props.rights_confirmed_by_user.const, true);
  assert.deepEqual([...(upload.inputSchema.required as readonly string[])].sort(), ["path", "rights_confirmed_by_user"]);
  for (const key of Object.keys(props)) assert.doesNotMatch(key, /likeness|consent|owns|ownership/i, `studio_upload must take no ${key}`);
  assert.ok(byName.get("studio_get_asset"), "studio_get_asset is a studio tool");
});

test("the type comes from the bytes, as the server reads it", () => {
  assert.deepEqual(sniffUpload(PNG), { kind: "image", mime: "image/png" });
  assert.deepEqual(sniffUpload(Buffer.from([0xff, 0xd8, 0xff, 0xe0])), { kind: "image", mime: "image/jpeg" });
  assert.deepEqual(sniffUpload(MP4), { kind: "video", mime: "video/mp4" });
  assert.deepEqual(sniffUpload(Buffer.concat([Buffer.from([0, 0, 0, 0x14]), Buffer.from("ftypqt  ")])), { kind: "video", mime: "video/quicktime" });
  assert.deepEqual(sniffUpload(Buffer.concat([Buffer.from([0, 0, 0, 0x14]), Buffer.from("ftypM4A ")])), { kind: "audio", mime: "audio/mp4" });
  assert.deepEqual(sniffUpload(WAV), { kind: "audio", mime: "audio/wav" });
  assert.deepEqual(sniffUpload(Buffer.from("ID3\x03\x00")), { kind: "audio", mime: "audio/mpeg" });
  assert.equal(sniffUpload(Buffer.from("<svg xmlns=...")), undefined);
  assert.equal(sniffUpload(Buffer.from("%PDF-1.7")), undefined);
});

test("without SDM_UPLOAD_DIR nothing is read or sent", async () => {
  await withApi({}, async ({ seen, studio }) => {
    await refused(studio().handle("studio_upload", { path: "x.png", rights_confirmed_by_user: true, contains_person: false }), /SDM_UPLOAD_DIR is not set/);
    assert.equal(uploadCalls(seen).length, 0);
  });
});

test("only files inside SDM_UPLOAD_DIR: '..', outside absolute paths, '~' and symbolic links that lead out are refused before any request", async () => {
  const f = await folders();
  try {
    await withApi({}, async ({ seen, studio }) => {
      const s = studio({ uploadDir: f.dir });
      const args = (p: string) => ({ path: p, rights_confirmed_by_user: true, contains_person: false });
      await refused(s.handle("studio_upload", args("../outside/secret.png")), /'\.\.' is refused/);
      await refused(s.handle("studio_upload", args("shoot/../../outside/secret.png")), /'\.\.' is refused/);
      await refused(s.handle("studio_upload", args(path.join(f.outside, "secret.png"))), /outside SDM_UPLOAD_DIR/);
      await refused(s.handle("studio_upload", args("/etc/passwd")), /outside SDM_UPLOAD_DIR/);
      await refused(s.handle("studio_upload", args("~/.ssh/id_rsa")), /'~' is not expanded/);
      await refused(s.handle("studio_upload", args("link-out.png")), /symbolic link/);
      await refused(s.handle("studio_upload", args("dir-out/secret.png")), /symbolic link/);
      await refused(s.handle("studio_upload", args("missing.png")), /no such file/);
      await refused(s.handle("studio_upload", args("shoot")), /not a regular file/);
      await refused(s.handle("studio_upload", args("")), /must name a file/);
      await refused(s.handle("studio_upload", args("a\0b")), /must name a file/);
      assert.equal(uploadCalls(seen).length, 0, "nothing was sent for any refused path");
    });
  } finally {
    await f.cleanup();
  }
});

test("the person's rights answer, the person question, the type and the size cap are checked before any request", async () => {
  const f = await folders();
  try {
    await writeFile(path.join(f.dir, "huge.png"), PNG);
    await truncate(path.join(f.dir, "huge.png"), 21 * 1024 * 1024);
    await withApi({}, async ({ seen, studio }) => {
      const s = studio({ uploadDir: f.dir });
      await refused(s.handle("studio_upload", { path: "shoot/product.png", contains_person: false }), /rights_confirmed_by_user must be exactly true/);
      await refused(s.handle("studio_upload", { path: "shoot/product.png", rights_confirmed_by_user: "yes", contains_person: false }), /rights_confirmed_by_user must be exactly true/);
      await refused(s.handle("studio_upload", { path: "shoot/product.png", rights_confirmed_by_user: true }), /contains_person is required for an image/);
      await refused(s.handle("studio_upload", { path: "clip.mp4", rights_confirmed_by_user: true }), /contains_person is required for a video/);
      await refused(s.handle("studio_upload", { path: "voice.wav", rights_confirmed_by_user: true, contains_person: false }), /only for an image or a video/);
      await refused(s.handle("studio_upload", { path: "notes.txt", rights_confirmed_by_user: true, contains_person: false }), /not an image/);
      await refused(s.handle("studio_upload", { path: "huge.png", rights_confirmed_by_user: true, contains_person: false }), /at most 20 MB/);
      await refused(s.handle("studio_upload", { path: "shoot/product.png", rights_confirmed_by_user: true, contains_person: false, wait_s: 99 }), /wait_s/);
      assert.equal(uploadCalls(seen).length, 0);
    });
  } finally {
    await f.cleanup();
  }
});

test("chunked: every chunk through the API with the key, then complete with the declaration only; a link inside the folder is fine", async () => {
  const f = await folders();
  try {
    const got = new Map<number, Buffer>();
    await withApi(chunkedRoutes(10, got, PNG.length), async ({ seen, studio }) => {
      const out = (await studio({ uploadDir: f.dir }).handle("studio_upload", { path: "link-in.png", rights_confirmed_by_user: true, contains_person: false })) as Record<string, unknown>;
      assert.equal(out.asset_id, "as_1");
      assert.equal(out.status, "ready");
      assert.equal(out.kind, "image");
      assert.match(String(out.next), /Uploading was free/);
      const start = seen.find((s) => s.method === "POST" && s.path === U)!;
      assert.deepEqual(start.body, { filename: "product.png", size: PNG.length, mime: "image/png", kind: "media" });
      assert.deepEqual(Buffer.concat([...got.entries()].sort(([a], [b]) => a - b).map(([, b]) => b)), PNG);
      for (const s of seen.filter((x) => x.path.startsWith(U))) assert.equal(s.headers.authorization, "Bearer sdm_live_secret_key");
      const chunk = seen.find((s) => s.method === "PUT")!;
      assert.equal(chunk.headers["content-type"], "application/octet-stream");
      const complete = seen.find((s) => s.path === `${U}/up_1/complete`)!;
      assert.deepEqual(complete.body, { declaration: { rightsConfirmed: true, containsPerson: false } });
      assert.doesNotMatch(complete.raw.toString(), /likeness|consent|owns/i);
    });
  } finally {
    await f.cleanup();
  }
});

test("a sound is declared without the person question", async () => {
  const f = await folders();
  try {
    const got = new Map<number, Buffer>();
    await withApi(chunkedRoutes(1024, got, WAV.length, () => READY("as_1", { kind: "audio", seconds: 12.5 })), async ({ seen, studio }) => {
      const out = (await studio({ uploadDir: f.dir }).handle("studio_upload", { path: "voice.wav", rights_confirmed_by_user: true })) as Record<string, unknown>;
      assert.equal(out.seconds, 12.5);
      assert.deepEqual(seen.find((s) => s.method === "POST" && s.path === U)!.body, { filename: "voice.wav", size: WAV.length, mime: "audio/wav", kind: "audio" });
      assert.deepEqual(seen.find((s) => s.path === `${U}/up_1/complete`)!.body, { declaration: { rightsConfirmed: true } });
    });
  } finally {
    await f.cleanup();
  }
});

test("single: one PUT to the storage with only the signed headers (never the API key), then it waits while the file is processed", async () => {
  const f = await folders();
  try {
    let polls = 0;
    await withApi(
      {
        [`POST ${U}`]: (_q, res, base) =>
          json(res, { uploadId: "up_1", mode: "single", expiresAt: 1, put: { url: `${base}/storage/single?X-Amz-Signature=abc`, method: "PUT", headers: { "content-type": "video/mp4", authorization: "Bearer injected", cookie: "x=1" }, expiresIn: 900 } }, 201),
        "PUT /storage/single": (_q, res) => {
          res.setHeader("etag", '"e1"');
          res.end();
        },
        [`POST ${U}/up_1/complete`]: (_q, res) => json(res, { id: "as_1", status: "processing", kind: "video" }, 201),
        "GET /api/v1/media/assets/as_1": (_q, res) => {
          polls++;
          json(res, polls < 3 ? { id: "as_1", status: "processing", kind: "video" } : READY("as_1", { kind: "video", mimeType: "video/mp4", seconds: 8, confirmInStudio: [{ code: "SOURCE_OWNERSHIP", text: "Confirm it is theirs in AI Studio." }] }));
        },
      },
      async ({ seen, studio }) => {
        const out = (await studio({ uploadDir: f.dir }).handle("studio_upload", { path: "clip.mp4", rights_confirmed_by_user: true, contains_person: true, wait_s: 5 })) as Record<string, unknown>;
        const put = seen.find((s) => s.path === "/storage/single")!;
        assert.deepEqual(put.raw, MP4);
        assert.equal(put.headers.authorization, undefined, "the storage never gets the API key or a server-sent Authorization");
        assert.equal(put.headers.cookie, undefined);
        assert.equal(put.headers["content-type"], "video/mp4");
        assert.equal(out.status, "ready");
        assert.equal(out.seconds, 8);
        assert.deepEqual(out.confirm_in_studio, [{ code: "SOURCE_OWNERSHIP", text: "Confirm it is theirs in AI Studio." }]);
        assert.match(String(out.next), /confirms in AI Studio/);
        assert.doesNotMatch(JSON.stringify(out), /http|storage\/single|Signature/);
        assert.deepEqual(seen.find((s) => s.path === `${U}/up_1/complete`)!.body, { declaration: { rightsConfirmed: true, containsPerson: true } });
      },
    );
  } finally {
    await f.cleanup();
  }
});

test("multipart: parts signed, sent in order with their ETags (a failed part is sent again), completed with the part list", async () => {
  const f = await folders();
  try {
    const parts = new Map<number, Buffer>();
    let failedOnce = false;
    const size = MP4.length;
    const partSize = 16;
    const count = Math.ceil(size / partSize);
    await withApi(
      {
        [`POST ${U}`]: (_q, res) => json(res, { uploadId: "up_1", mode: "multipart", partSize, partCount: count, expiresAt: 1 }, 201),
        [`POST ${U}/up_1/parts`]: (q, res, base) => json(res, { parts: (q.body as { partNumbers: number[] }).partNumbers.map((n) => ({ n, url: `${base}/storage/part/${n}?sig=1` })), expiresIn: 3600 }),
        ...Object.fromEntries(
          Array.from({ length: count }, (_, i) => [
            `PUT /storage/part/${i + 1}`,
            ((q, res) => {
              if (i === 1 && !failedOnce) {
                failedOnce = true;
                res.statusCode = 503;
                return res.end();
              }
              parts.set(i + 1, q.raw);
              res.setHeader("etag", `"etag-${i + 1}"`);
              res.end();
            }) as Handler,
          ]),
        ),
        [`POST ${U}/up_1/complete`]: (_q, res) => json(res, { id: "as_1", status: "ready", kind: "video" }, 201),
        "GET /api/v1/media/assets/as_1": (_q, res) => json(res, READY("as_1", { kind: "video" })),
      },
      async ({ seen, studio }) => {
        await studio({ uploadDir: f.dir }).handle("studio_upload", { path: "clip.mp4", rights_confirmed_by_user: true, contains_person: false });
        assert.deepEqual(seen.find((s) => s.path === `${U}/up_1/parts`)!.body, { partNumbers: Array.from({ length: count }, (_, i) => i + 1) });
        assert.deepEqual(Buffer.concat([...parts.entries()].sort(([a], [b]) => a - b).map(([, b]) => b)), MP4);
        assert.ok(failedOnce, "the 503 part was sent again");
        assert.deepEqual(seen.find((s) => s.path === `${U}/up_1/complete`)!.body, {
          declaration: { rightsConfirmed: true, containsPerson: false },
          parts: Array.from({ length: count }, (_, i) => ({ n: i + 1, etag: `"etag-${i + 1}"` })),
        });
        for (const s of seen.filter((x) => x.path.startsWith("/storage"))) assert.equal(s.headers.authorization, undefined);
      },
    );
  } finally {
    await f.cleanup();
  }
});

test("a refused storage PUT or an upload address that is not https gives the upload up (DELETE) and never shows the address", async () => {
  const f = await folders();
  try {
    for (const scenario of ["refused", "plain-http"] as const) {
      await withApi(
        {
          [`POST ${U}`]: (_q, res, base) =>
            json(res, { uploadId: "up_1", mode: "single", put: { url: scenario === "refused" ? `${base}/storage/single?X-Amz-Signature=abc` : "http://storage.example.com/x?sig=1", method: "PUT", headers: {} } }, 201),
          "PUT /storage/single": (_q, res) => {
            res.statusCode = 403;
            res.end("<Error>SignatureDoesNotMatch at http://storage.example.com</Error>");
          },
          [`DELETE ${U}/up_1`]: (_q, res) => json(res, { ok: true, status: "aborted" }),
        },
        async ({ seen, studio }) => {
          await assert.rejects(studio({ uploadDir: f.dir }).handle("studio_upload", { path: "shoot/product.png", rights_confirmed_by_user: true, contains_person: false }), (err: unknown) => {
            assert.ok(err instanceof StudioToolError);
            assert.match(err.message, scenario === "refused" ? /storage refused the file \(HTTP 403\)/ : /not https/);
            assert.doesNotMatch(err.message, /http:\/\/|Signature/);
            return true;
          });
          assert.equal(seen.filter((s) => s.method === "DELETE" && s.path === `${U}/up_1`).length, 1);
          assert.equal(seen.filter((s) => s.path.endsWith("/complete")).length, 0);
          if (scenario === "refused") assert.equal(seen.filter((s) => s.path === "/storage/single").length, 1, "a 403 is not sent again");
        },
      );
    }
  } finally {
    await f.cleanup();
  }
});

test("a consent refusal from the server is explained, and the upload is given up", async () => {
  const f = await folders();
  try {
    await withApi(
      {
        ...chunkedRoutes(1024, new Map(), PNG.length),
        [`POST ${U}/up_1/complete`]: (_q, res) => json(res, { error: "An API key cannot record consent", code: "CONSENT_REQUIRES_STUDIO", fields: ["declaration.likenessPermission"] }, 422),
        [`DELETE ${U}/up_1`]: (_q, res) => json(res, { ok: true, status: "aborted" }),
      },
      async ({ seen, studio }) => {
        await refused(studio({ uploadDir: f.dir }).handle("studio_upload", { path: "shoot/product.png", rights_confirmed_by_user: true, contains_person: true }), /CONSENT_REQUIRES_STUDIO.*AI Studio in the browser/);
        assert.equal(seen.filter((s) => s.method === "DELETE").length, 1);
      },
    );
  } finally {
    await f.cleanup();
  }
});

test("studio_get_asset reads the asset and waits while it is processing", async () => {
  let polls = 0;
  await withApi(
    {
      "GET /api/v1/media/assets/as_9": (_q, res) => {
        polls++;
        json(res, polls < 2 ? { id: "as_9", status: "processing", kind: "image" } : READY("as_9", { role: "person", likenessConsent: false, confirmInStudio: [{ code: "LIKENESS_CONSENT", text: "Record permission in AI Studio." }] }));
      },
    },
    async ({ studio }) => {
      const s = studio();
      const first = (await s.handle("studio_get_asset", { asset_id: "as_9" })) as Record<string, unknown>;
      assert.equal(first.status, "processing");
      assert.match(String(first.next), /studio_get_asset/);
      const ready = (await s.handle("studio_get_asset", { asset_id: "as_9", wait_s: 5 })) as Record<string, unknown>;
      assert.equal(ready.status, "ready");
      assert.deepEqual(ready.confirm_in_studio, [{ code: "LIKENESS_CONSENT", text: "Record permission in AI Studio." }]);
      await refused(s.handle("studio_get_asset", {}), /asset_id is required/);
    },
  );
});
