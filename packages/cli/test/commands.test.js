import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { run } from "../src/cli.js";
import { commands } from "../src/commands/index.js";
import { installMockFetch } from "../test-support/mock-fetch.js";
import { captureConsole } from "../test-support/capture-console.js";

const API_KEY = "sdm_live_test0000000000000000000000000000000000";
const BASE_URL = "http://localhost:3400";
const AUTH_ARGS = ["--api-key", API_KEY, "--url", BASE_URL];

// Config paths guaranteed not to exist, so tests that don't otherwise
// isolate the config file (e.g. via tmpEnv()) never accidentally read a real
// ~/.sdm.json (or, ASOS-88: a real legacy ~/.smdm.json) on the machine
// running the suite. Both must be set — loadConfig() falls back from the new
// path to the legacy SMDM_CONFIG_PATH one (see src/lib/config.js) when the
// new path's file doesn't exist, so isolating only SDM_CONFIG_PATH and
// leaving SMDM_CONFIG_PATH unset would still let a real ~/.smdm.json leak in.
const NO_CONFIG_PATH = join(tmpdir(), "sdm-cli-test-no-such-dir", ".sdm.json");
const NO_LEGACY_CONFIG_PATH = join(tmpdir(), "sdm-cli-test-no-such-dir", ".smdm.json");
const ISOLATED_CONFIG_ENV = { SDM_CONFIG_PATH: NO_CONFIG_PATH, SMDM_CONFIG_PATH: NO_LEGACY_CONFIG_PATH };

function tmpEnv() {
  const dir = mkdtempSync(join(tmpdir(), "sdm-cli-test-"));
  return { env: { SDM_CONFIG_PATH: join(dir, ".sdm.json"), SMDM_CONFIG_PATH: join(dir, ".smdm.json") }, dir };
}

// A TTY-flavored stdin: ends with `answer` on the next tick, same pattern
// as packages/cli/test/confirm.test.js's ttyInput(), reused here to drive
// the interactive y/N prompt (resolvePendingFingerprint -> confirmLocally
// -> prompt) end-to-end through `sdm approve`/`sdm reject`, not just
// confirmLocally() in isolation.
function ttyInput(answer) {
  const input = new PassThrough();
  input.isTTY = true;
  setImmediate(() => input.end(answer));
  return input;
}

// Runs `fn` with `process.stdin` replaced by a TTY stream that answers
// `answer`. The interactive prompt's question text is written directly to
// `output` (real stdout/stderr — outside console.log/console.error, so
// captureConsole() doesn't catch it) as a harmless side effect; deliberately
// NOT stubbing process.stdout/stderr.write here to swallow it — an earlier
// version of this helper did, and stubbing those globally turned out to
// corrupt node:test's own TAP reporting (its "ok N - ..." lines write to
// stdout too), silently dropping dozens of unrelated tests from the run
// with no failure reported. console.log/console.error are untouched, so
// callers can still assert on captureConsole()'s logs/errors as usual.
async function withTTYAnswer(answer, fn) {
  const originalStdin = process.stdin;
  Object.defineProperty(process, "stdin", { value: ttyInput(answer), configurable: true });
  try {
    return await fn();
  } finally {
    Object.defineProperty(process, "stdin", { value: originalStdin, configurable: true });
  }
}

async function withMock(handler, fn) {
  const mock = installMockFetch(handler);
  const cap = captureConsole();
  try {
    return await fn({ calls: mock.calls, logs: cap.logs, errors: cap.errors });
  } finally {
    mock.restore();
    cap.restore();
  }
}

test("login: verifies the key, saves it, and never echoes it in output (AC2)", async () => {
  const { env, dir } = tmpEnv();
  try {
    await withMock(
      ({ method, pathname, headers }) => {
        assert.equal(method, "GET");
        assert.equal(pathname, "/api/v1/packs");
        assert.equal(headers.Authorization, `Bearer ${API_KEY}`);
        return { status: 200, body: { packs: [], total: 3 } };
      },
      async ({ logs }) => {
        const code = await run(["login", ...AUTH_ARGS], { env });
        assert.equal(code, 0);
        const printed = logs.join("\n");
        assert.ok(printed.includes("Logged in"));
        assert.ok(!printed.includes(API_KEY), "the full API key must never be printed");
        assert.ok(printed.includes(API_KEY.slice(0, 12)), "a masked prefix should be shown for confirmation");
      },
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("login: fails with a usage error (exit 2) when no key is available and stdin is not a TTY", async () => {
  const { env, dir } = tmpEnv();
  try {
    const cap = captureConsole();
    let code;
    try {
      code = await run(["login"], { env });
    } finally {
      cap.restore();
    }
    assert.equal(code, 2);
    assert.ok(cap.errors.join("\n").toLowerCase().includes("api key"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("login: prints each legacy SMDM_API_KEY/SMDM_API_URL deprecation notice only once, not once per resolution (review round 1 — cli.js's resolveAuth() and login.js's own re-derivation were each printing it, doubling the output)", async () => {
  const { env, dir } = tmpEnv();
  const LEGACY_KEY = "smdm_live_test0000000000000000000000000000000000";
  try {
    await withMock(
      ({ method, pathname, headers }) => {
        assert.equal(method, "GET");
        assert.equal(pathname, "/api/v1/packs");
        assert.equal(headers.Authorization, `Bearer ${LEGACY_KEY}`);
        return { status: 200, body: { packs: [], total: 0 } };
      },
      async ({ logs, errors }) => {
        const code = await run(["login"], { env: { ...env, SMDM_API_KEY: LEGACY_KEY, SMDM_API_URL: BASE_URL } });
        assert.equal(code, 0);
        assert.ok(logs.join("\n").includes("Logged in"));
        const keyNotices = errors.filter((l) => l.includes("SMDM_API_KEY is deprecated")).length;
        const urlNotices = errors.filter((l) => l.includes("SMDM_API_URL is deprecated")).length;
        assert.equal(keyNotices, 1, `expected exactly 1 SMDM_API_KEY deprecation notice, got ${keyNotices}: ${JSON.stringify(errors)}`);
        assert.equal(urlNotices, 1, `expected exactly 1 SMDM_API_URL deprecation notice, got ${urlNotices}: ${JSON.stringify(errors)}`);
      },
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a command authenticates via SDM_API_KEY env var, not just --api-key", async () => {
  await withMock(
    ({ headers }) => {
      assert.equal(headers.Authorization, `Bearer ${API_KEY}`);
      return { status: 200, body: { voices: [{ id: "v1", name: "Default", isDefault: true }] } };
    },
    async ({ logs }) => {
      const code = await run(["brand"], {
        env: { SDM_API_KEY: API_KEY, SDM_API_URL: BASE_URL, ...ISOLATED_CONFIG_ENV },
      });
      assert.equal(code, 0);
      assert.ok(logs.join("\n").includes("Default"));
    },
  );
});

test("ASOS-88: a command still authenticates via the legacy SMDM_API_KEY/SMDM_API_URL env vars", async () => {
  const LEGACY_KEY = "smdm_live_test0000000000000000000000000000000000";
  await withMock(
    ({ headers }) => {
      assert.equal(headers.Authorization, `Bearer ${LEGACY_KEY}`);
      return { status: 200, body: { voices: [{ id: "v1", name: "Default", isDefault: true }] } };
    },
    async ({ logs, errors }) => {
      const code = await run(["brand"], {
        env: { SMDM_API_KEY: LEGACY_KEY, SMDM_API_URL: BASE_URL, ...ISOLATED_CONFIG_ENV },
      });
      assert.equal(code, 0);
      assert.ok(logs.join("\n").includes("Default"));
      assert.ok(
        errors.join("\n").includes("SMDM_API_KEY") && errors.join("\n").includes("SMDM_API_URL"),
        "using the legacy env var names should print a deprecation notice for each",
      );
    },
  );
});

test("a command without any credentials fails with a usage error, not a crash", async () => {
  const cap = captureConsole();
  let code;
  try {
    code = await run(["brand"], { env: ISOLATED_CONFIG_ENV });
  } finally {
    cap.restore();
  }
  assert.equal(code, 2);
  assert.ok(cap.errors.join("\n").toLowerCase().includes("not logged in"));
});

test("a command refuses a plain http:// --url against a non-loopback host, end-to-end via run()", async () => {
  let fetchCalled = false;
  await withMock(
    () => {
      fetchCalled = true;
      return { status: 200, body: { voices: [] } };
    },
    async () => {
      const cap = captureConsole();
      let code;
      try {
        code = await run(["brand", "--api-key", API_KEY, "--url", "http://example.com"], {
          env: ISOLATED_CONFIG_ENV,
        });
      } finally {
        cap.restore();
      }
      assert.equal(code, 2);
    },
  );
  assert.equal(fetchCalled, false);
});

test("--insecure allows a plain http:// --url against a non-loopback host, end-to-end via run()", async () => {
  await withMock(
    () => ({ status: 200, body: { voices: [] } }),
    async () => {
      const code = await run(["brand", "--api-key", API_KEY, "--url", "http://example.com", "--insecure"], {
        env: ISOLATED_CONFIG_ENV,
      });
      assert.equal(code, 0);
    },
  );
});

test("draft: creates a pack from a URL (source.type=article by default)", async () => {
  await withMock(
    ({ method, pathname, body }) => {
      assert.equal(method, "POST");
      assert.equal(pathname, "/api/v1/packs");
      assert.deepEqual(body, { source: { type: "article", url: "https://example.com/post" } });
      return { status: 202, body: { id: "pack_1", status: "created", statusUrl: "/api/v1/packs/pack_1" } };
    },
    async ({ logs }) => {
      const code = await run(["draft", "https://example.com/post", ...AUTH_ARGS]);
      assert.equal(code, 0);
      assert.ok(logs.join("\n").includes("pack_1"));
    },
  );
});

test("draft: --type text sends the argument as the text, not as a URL (ASOS-933)", async () => {
  await withMock(
    ({ method, pathname, body }) => {
      assert.equal(method, "POST");
      assert.equal(pathname, "/api/v1/packs");
      assert.deepEqual(body, { source: { type: "text", text: "Three habits for a calm morning" }, title: "Mornings" });
      return { status: 202, body: { id: "pack_t", status: "generating", statusUrl: "/api/v1/packs/pack_t" } };
    },
    async ({ logs }) => {
      const code = await run(["draft", "Three habits for a calm morning", "--type", "text", "--title", "Mornings", ...AUTH_ARGS]);
      assert.equal(code, 0);
      assert.ok(logs.join("\n").includes("pack_t"));
    },
  );
});

test("draft: reads text from stdin for the '-' source and honors --voice", async () => {
  await withMock(
    ({ body }) => {
      assert.equal(body.source.type, "text");
      assert.equal(body.source.text, "hello from stdin");
      assert.deepEqual(body.options, { voiceId: "voice_9" });
      return { status: 202, body: { id: "pack_2", status: "generating", statusUrl: "/api/v1/packs/pack_2" } };
    },
    async () => {
      const originalStdin = process.stdin;
      const fakeStdin = (async function* () {
        yield "hello from stdin";
      })();
      Object.defineProperty(process, "stdin", { value: fakeStdin, configurable: true });
      try {
        const code = await run(["draft", "-", "--voice", "voice_9", ...AUTH_ARGS]);
        assert.equal(code, 0);
      } finally {
        Object.defineProperty(process, "stdin", { value: originalStdin, configurable: true });
      }
    },
  );
});

test("draft: missing url/stdin marker is a usage error", async () => {
  const cap = captureConsole();
  let code;
  try {
    code = await run(["draft", ...AUTH_ARGS]);
  } finally {
    cap.restore();
  }
  assert.equal(code, 2);
});

// ---------------------------------------------------------------------------
// draft --type manual (ASOS-57): the no-AI manual-create path
// ---------------------------------------------------------------------------

test("draft --type manual: sends source.type manual, text (positional arg), and --channels", async () => {
  await withMock(
    ({ method, pathname, body }) => {
      assert.equal(method, "POST");
      assert.equal(pathname, "/api/v1/packs");
      assert.deepEqual(body, {
        source: { type: "manual", text: "Ship day! Here's what shipped..." },
        channels: ["conn_x", "linkedin"],
      });
      return { status: 201, body: { id: "pack_1", status: "ready", statusUrl: "/api/v1/packs/pack_1" } };
    },
    async ({ logs }) => {
      const code = await run([
        "draft",
        "Ship day! Here's what shipped...",
        "--type",
        "manual",
        "--channels",
        "conn_x, linkedin",
        ...AUTH_ARGS,
      ]);
      assert.equal(code, 0);
      assert.ok(logs.join("\n").includes("pack_1"));
    },
  );
});

test("draft --type manual: reads text from stdin for '-', same as other types", async () => {
  await withMock(
    ({ body }) => {
      assert.deepEqual(body, { source: { type: "manual", text: "hello from stdin" }, channels: ["x"] });
      return { status: 201, body: { id: "pack_2", status: "ready", statusUrl: "/api/v1/packs/pack_2" } };
    },
    async () => {
      const originalStdin = process.stdin;
      const fakeStdin = (async function* () {
        yield "hello from stdin";
      })();
      Object.defineProperty(process, "stdin", { value: fakeStdin, configurable: true });
      try {
        const code = await run(["draft", "-", "--type", "manual", "--channels", "x", ...AUTH_ARGS]);
        assert.equal(code, 0);
      } finally {
        Object.defineProperty(process, "stdin", { value: originalStdin, configurable: true });
      }
    },
  );
});

test("draft --type manual: missing --channels is a usage error, no API call", async () => {
  let called = false;
  await withMock(
    () => {
      called = true;
      return { status: 201, body: {} };
    },
    async () => {
      const cap = captureConsole();
      let code;
      try {
        code = await run(["draft", "some text", "--type", "manual", ...AUTH_ARGS]);
      } finally {
        cap.restore();
      }
      assert.equal(code, 2);
    },
  );
  assert.equal(called, false, "the API must never be called without --channels for a manual draft");
});

test("draft --type manual: a --channels value that resolves to zero channels (e.g. \",\" or \" , \") is also a usage error, no API call", async () => {
  for (const malformed of [",", " , ", ",,"]) {
    let called = false;
    await withMock(
      () => {
        called = true;
        return { status: 201, body: {} };
      },
      async () => {
        const cap = captureConsole();
        let code;
        try {
          code = await run(["draft", "some text", "--type", "manual", "--channels", malformed, ...AUTH_ARGS]);
        } finally {
          cap.restore();
        }
        assert.equal(code, 2, `--channels ${JSON.stringify(malformed)} should be a usage error`);
      },
    );
    assert.equal(called, false, `the API must never be called for --channels ${JSON.stringify(malformed)}`);
  }
});

test("draft --type manual: --voice is ignored (never sent) since manual create has no AI generation step", async () => {
  await withMock(
    ({ body }) => {
      assert.equal("options" in body, false, "manual create must not send options.voiceId");
      return { status: 201, body: { id: "pack_3", status: "ready", statusUrl: "/api/v1/packs/pack_3" } };
    },
    async () => {
      const code = await run(["draft", "text", "--type", "manual", "--channels", "x", "--voice", "v1", ...AUTH_ARGS]);
      assert.equal(code, 0);
    },
  );
});

// ---------------------------------------------------------------------------
// draft --variant (ASOS-60 / R-045): per-channel text overrides for manual create
// ---------------------------------------------------------------------------

// A minimal `GET /api/v1/connections` fixture, used whenever a --variant
// test needs the CLI's channel-token -> platform resolution (ASOS-60 review
// round 1) to succeed — mirrors the real route's shape (id + lowercase
// platform; see app/src/app/api/v1/connections/route.ts).
function connectionsFixture(entries) {
  return {
    connections: entries.map(({ id, platform }) => ({ id, platform, label: platform, status: "live" })),
  };
}

test("draft --type manual --variant: sends variants keyed by channel, exactly as the v1 route expects", async () => {
  await withMock(
    ({ method, pathname, body }) => {
      if (method === "GET" && pathname === "/api/v1/connections") {
        return {
          status: 200,
          body: connectionsFixture([
            { id: "conn_li", platform: "linkedin" },
            { id: "conn_bs", platform: "bluesky" },
          ]),
        };
      }
      assert.equal(method, "POST");
      assert.equal(pathname, "/api/v1/packs");
      assert.deepEqual(body, {
        source: { type: "manual", text: "base text" },
        channels: ["linkedin", "bluesky"],
        variants: { linkedin: "a longer LinkedIn-specific version" },
      });
      return { status: 201, body: { id: "pack_1", status: "ready", statusUrl: "/api/v1/packs/pack_1" } };
    },
    async () => {
      const code = await run([
        "draft",
        "base text",
        "--type",
        "manual",
        "--channels",
        "linkedin,bluesky",
        "--variant",
        "linkedin=a longer LinkedIn-specific version",
        ...AUTH_ARGS,
      ]);
      assert.equal(code, 0);
    },
  );
});

test("draft --type manual --variant: repeatable, one per channel", async () => {
  await withMock(
    ({ method, pathname, body }) => {
      if (method === "GET" && pathname === "/api/v1/connections") {
        return {
          status: 200,
          body: connectionsFixture([
            { id: "conn_li", platform: "linkedin" },
            { id: "conn_bs", platform: "bluesky" },
          ]),
        };
      }
      assert.deepEqual(body.variants, {
        linkedin: "linkedin version",
        bluesky: "bluesky version",
      });
      return { status: 201, body: { id: "pack_2", status: "ready", statusUrl: "/api/v1/packs/pack_2" } };
    },
    async () => {
      const code = await run([
        "draft",
        "base text",
        "--type",
        "manual",
        "--channels",
        "linkedin,bluesky",
        "--variant",
        "linkedin=linkedin version",
        "--variant",
        "bluesky=bluesky version",
        ...AUTH_ARGS,
      ]);
      assert.equal(code, 0);
    },
  );
});

test("draft --type manual --variant: a value containing '=' keeps everything after the first '=' as text", async () => {
  await withMock(
    ({ method, pathname, body }) => {
      if (method === "GET" && pathname === "/api/v1/connections") {
        return { status: 200, body: connectionsFixture([{ id: "conn_li", platform: "linkedin" }]) };
      }
      assert.deepEqual(body.variants, { linkedin: "check this out: a=b" });
      return { status: 201, body: { id: "pack_3", status: "ready", statusUrl: "/api/v1/packs/pack_3" } };
    },
    async () => {
      const code = await run([
        "draft",
        "base text",
        "--type",
        "manual",
        "--channels",
        "linkedin",
        "--variant",
        "linkedin=check this out: a=b",
        ...AUTH_ARGS,
      ]);
      assert.equal(code, 0);
    },
  );
});

test("draft --type manual --variant: a channel not among --channels (by token or platform) is a usage error, no create-pack call", async () => {
  let createCalled = false;
  await withMock(
    ({ method, pathname }) => {
      if (method === "GET" && pathname === "/api/v1/connections") {
        return { status: 200, body: connectionsFixture([{ id: "conn_li", platform: "linkedin" }, { id: "conn_bs", platform: "bluesky" }]) };
      }
      createCalled = true;
      return { status: 201, body: {} };
    },
    async () => {
      const cap = captureConsole();
      let code;
      try {
        code = await run([
          "draft",
          "base text",
          "--type",
          "manual",
          "--channels",
          "linkedin,bluesky",
          "--variant",
          "x=not a targeted channel",
          ...AUTH_ARGS,
        ]);
      } finally {
        cap.restore();
      }
      assert.equal(code, 2);
    },
  );
  assert.equal(createCalled, false, "the pack must never be created for a --variant channel outside --channels");
});

// ---------------------------------------------------------------------------
// ASOS-60 fix (correctness): a --variant channel must also match by the
// RESOLVED PLATFORM of a --channels entry, not only its raw token — every
// other surface (API/MCP/SDKs) keys `variants` by platform regardless of how
// the channel was identified, so `--channels <connectionId>` +
// `--variant <platform>=...` (found failing via the multi-surface Playwright
// suite, CMP-030/E2E-006, once --channels is given as connectionIds — as it
// always is from the browser/API/MCP/SDK surfaces) must resolve too.
// ---------------------------------------------------------------------------

test("draft --type manual --variant: --channels given as connectionIds resolves --variant by platform name (ASOS-60 fix)", async () => {
  await withMock(
    ({ method, pathname, body }) => {
      if (method === "GET" && pathname === "/api/v1/connections") {
        return {
          status: 200,
          body: connectionsFixture([
            { id: "conn_csv_1", platform: "buffer_csv" },
            { id: "conn_bsky_1", platform: "bluesky" },
          ]),
        };
      }
      assert.equal(method, "POST");
      assert.deepEqual(body, {
        source: { type: "manual", text: "base text" },
        channels: ["conn_csv_1", "conn_bsky_1"],
        variants: { bluesky: "bluesky-only text" },
      });
      return { status: 201, body: { id: "pack_z", status: "ready", statusUrl: "/api/v1/packs/pack_z" } };
    },
    async () => {
      const code = await run([
        "draft",
        "base text",
        "--type",
        "manual",
        "--channels",
        "conn_csv_1,conn_bsky_1",
        "--variant",
        "bluesky=bluesky-only text",
        ...AUTH_ARGS,
      ]);
      assert.equal(code, 0);
    },
  );
});

test("draft --type manual --variant: a platform name matching two targeted --channels connections is an ambiguous usage error", async () => {
  let createCalled = false;
  await withMock(
    ({ method, pathname }) => {
      if (method === "GET" && pathname === "/api/v1/connections") {
        return {
          status: 200,
          body: connectionsFixture([
            { id: "conn_x_1", platform: "x" },
            { id: "conn_x_2", platform: "x" },
          ]),
        };
      }
      createCalled = true;
      return { status: 201, body: {} };
    },
    async () => {
      const cap = captureConsole();
      let code;
      try {
        code = await run([
          "draft",
          "base text",
          "--type",
          "manual",
          "--channels",
          "conn_x_1,conn_x_2",
          "--variant",
          "x=which one?",
          ...AUTH_ARGS,
        ]);
      } finally {
        cap.restore();
      }
      assert.equal(code, 2);
    },
  );
  assert.equal(createCalled, false, "the pack must never be created for an ambiguous platform-name --variant target");
});

test("draft --type manual --variant: a malformed value (no '=') is a usage error, no API call", async () => {
  let called = false;
  await withMock(
    () => {
      called = true;
      return { status: 201, body: {} };
    },
    async () => {
      const cap = captureConsole();
      let code;
      try {
        code = await run([
          "draft",
          "base text",
          "--type",
          "manual",
          "--channels",
          "linkedin",
          "--variant",
          "linkedin-no-equals-sign",
          ...AUTH_ARGS,
        ]);
      } finally {
        cap.restore();
      }
      assert.equal(code, 2);
    },
  );
  assert.equal(called, false, "the API must never be called for a malformed --variant value");
});

test("draft --type manual --variant: the same channel given twice is a usage error, no API call", async () => {
  let called = false;
  await withMock(
    () => {
      called = true;
      return { status: 201, body: {} };
    },
    async () => {
      const cap = captureConsole();
      let code;
      try {
        code = await run([
          "draft",
          "base text",
          "--type",
          "manual",
          "--channels",
          "linkedin",
          "--variant",
          "linkedin=first",
          "--variant",
          "linkedin=second",
          ...AUTH_ARGS,
        ]);
      } finally {
        cap.restore();
      }
      assert.equal(code, 2);
    },
  );
  assert.equal(called, false, "the API must never be called for a --variant channel given twice");
});

// ASOS-60 review round 1 (tests, info): the local, no-network-call dedupe
// above only catches the *same* --channels token targeted twice. It cannot
// catch two *different* --channels tokens (e.g. a connectionId and that
// connection's platform code) that resolve to the same platform — that
// duplicate is only caught later, by the `hasOwnProperty` guard in the main
// resolution loop, after the `GET /api/v1/connections` lookup. No test
// exercised that path directly; add one.
test("draft --type manual --variant: the same platform via two different --channels tokens is a usage error, no create-pack call", async () => {
  let createCalled = false;
  await withMock(
    ({ method, pathname }) => {
      if (method === "GET" && pathname === "/api/v1/connections") {
        return {
          status: 200,
          body: connectionsFixture([{ id: "conn_li", platform: "linkedin" }]),
        };
      }
      createCalled = true;
      return { status: 201, body: {} };
    },
    async () => {
      const cap = captureConsole();
      let code;
      try {
        code = await run([
          "draft",
          "base text",
          "--type",
          "manual",
          // Both tokens name the same underlying LinkedIn connection: its
          // connectionId, and its (lowercase) platform code.
          "--channels",
          "conn_li,linkedin",
          "--variant",
          "conn_li=first",
          "--variant",
          "linkedin=second",
          ...AUTH_ARGS,
        ]);
      } finally {
        cap.restore();
      }
      assert.equal(code, 2);
    },
  );
  assert.equal(
    createCalled,
    false,
    "the pack must never be created when two --channels tokens resolve to the same platform",
  );
});

// ASOS-60 review round 1 (security, info): `target.platform` in the
// duplicate-platform UsageError above comes straight from the server's `GET
// /api/v1/connections` response, and cli.js prints a UsageError's message to
// stderr with no sanitization of its own (unlike the ApiError/generic-error
// paths). A compromised or buggy API response could otherwise inject
// control/ANSI bytes into the user's terminal. Mutation-checked: removing
// the `sanitizeText(...)` wrapper around `target.platform` in draft.js turns
// this test red (the raw ESC byte reaches the message); restoring it is
// green again.
test("draft --type manual --variant: a server-controlled platform string in the duplicate-platform error is sanitized", async () => {
  const weirdPlatform = "insta\u001b[31mgram";
  await withMock(
    ({ method, pathname }) => {
      if (method === "GET" && pathname === "/api/v1/connections") {
        return {
          status: 200,
          body: connectionsFixture([
            { id: "conn_a", platform: weirdPlatform },
            { id: "conn_b", platform: weirdPlatform },
          ]),
        };
      }
      return { status: 201, body: {} };
    },
    async () => {
      const cap = captureConsole();
      let code;
      try {
        code = await run([
          "draft",
          "base text",
          "--type",
          "manual",
          "--channels",
          "conn_a,conn_b",
          "--variant",
          "conn_a=first",
          "--variant",
          "conn_b=second",
          ...AUTH_ARGS,
        ]);
      } finally {
        cap.restore();
      }
      assert.equal(code, 2);
      const printed = cap.errors.join("\n");
      assert.ok(!printed.includes("\u001b"), "the raw ESC byte must not reach the terminal");
      assert.ok(printed.includes("more than once"), "the error should still explain the conflict");
    },
  );
});

// ---------------------------------------------------------------------------
// ASOS-60 review round 1 (correctness, high + medium — deduped): --variant
// must key `variants` by the RESOLVED platform code, not the raw --channels
// token, since that's what the v1 route (createManualPack) validates
// against. These exercise the two documented forms --channels itself
// accepts (connectionId, and a platform code in any case) that the raw-token
// key used to send unresolved and which the server would then reject.
// ---------------------------------------------------------------------------

test("draft --type manual --variant: a --channels connectionId resolves the --variant key to its platform (ASOS-60 review round 1)", async () => {
  await withMock(
    ({ method, pathname, body }) => {
      if (method === "GET" && pathname === "/api/v1/connections") {
        return { status: 200, body: connectionsFixture([{ id: "conn_linkedin", platform: "linkedin" }]) };
      }
      assert.equal(method, "POST");
      assert.equal(pathname, "/api/v1/packs");
      assert.deepEqual(body, {
        source: { type: "manual", text: "base text" },
        channels: ["conn_linkedin"],
        variants: { linkedin: "conn-id targeted variant" },
      });
      return { status: 201, body: { id: "pack_x", status: "ready", statusUrl: "/api/v1/packs/pack_x" } };
    },
    async () => {
      const code = await run([
        "draft",
        "base text",
        "--type",
        "manual",
        "--channels",
        "conn_linkedin",
        "--variant",
        "conn_linkedin=conn-id targeted variant",
        ...AUTH_ARGS,
      ]);
      assert.equal(code, 0);
    },
  );
});

test("draft --type manual --variant: a mixed-case --channels platform code sends the lowercase platform key the v1 route expects (ASOS-60 review round 1)", async () => {
  await withMock(
    ({ method, pathname, body }) => {
      if (method === "GET" && pathname === "/api/v1/connections") {
        return { status: 200, body: connectionsFixture([{ id: "conn_li", platform: "linkedin" }]) };
      }
      assert.equal(method, "POST");
      assert.deepEqual(body, {
        source: { type: "manual", text: "base text" },
        channels: ["LinkedIn"],
        variants: { linkedin: "case variant" },
      });
      return { status: 201, body: { id: "pack_y", status: "ready", statusUrl: "/api/v1/packs/pack_y" } };
    },
    async () => {
      const code = await run([
        "draft",
        "base text",
        "--type",
        "manual",
        "--channels",
        "LinkedIn",
        "--variant",
        "LinkedIn=case variant",
        ...AUTH_ARGS,
      ]);
      assert.equal(code, 0);
    },
  );
});

test("draft --type manual --variant: a --channels token that doesn't resolve to a connected channel is a usage error, no create-pack call", async () => {
  let createCalled = false;
  await withMock(
    ({ method, pathname }) => {
      if (method === "GET" && pathname === "/api/v1/connections") {
        return { status: 200, body: connectionsFixture([]) };
      }
      createCalled = true;
      return { status: 201, body: {} };
    },
    async () => {
      const cap = captureConsole();
      let code;
      try {
        code = await run([
          "draft",
          "base text",
          "--type",
          "manual",
          "--channels",
          "linkedin",
          "--variant",
          "linkedin=x",
          ...AUTH_ARGS,
        ]);
      } finally {
        cap.restore();
      }
      assert.equal(code, 2);
    },
  );
  assert.equal(createCalled, false, "the pack must never be created for an unresolved --variant channel");
});

test("draft --type manual --variant: a bare --variant (no value) is a UsageError (exit 2), not a crash", async () => {
  let called = false;
  await withMock(
    () => {
      called = true;
      return { status: 201, body: {} };
    },
    async () => {
      const cap = captureConsole();
      let code;
      try {
        // `--variant` immediately followed by another recognized flag (or at
        // the end of argv) resolves to boolean `true` in parseFlags, not a
        // string — this used to throw an uncaught TypeError (exit 1).
        code = await run([
          "draft",
          "base text",
          "--type",
          "manual",
          "--channels",
          "linkedin",
          "--variant",
          "--wait",
          ...AUTH_ARGS,
        ]);
      } finally {
        cap.restore();
      }
      assert.equal(code, 2);
      const printed = cap.errors.join("\n");
      assert.ok(!/is not a function/i.test(printed), "must not leak an internal TypeError message");
    },
  );
  assert.equal(called, false, "the API must never be called for a bare --variant");
});

test("draft --variant without --type manual is a usage error, no API call", async () => {
  let called = false;
  await withMock(
    () => {
      called = true;
      return { status: 202, body: {} };
    },
    async () => {
      const cap = captureConsole();
      let code;
      try {
        code = await run(["draft", "https://example.com/post", "--variant", "linkedin=x", ...AUTH_ARGS]);
      } finally {
        cap.restore();
      }
      assert.equal(code, 2);
    },
  );
  assert.equal(called, false, "the API must never be called for --variant outside --type manual");
});

// ---------------------------------------------------------------------------
// Unknown flags (ASOS-60 / R-045): rejected with a UsageError (exit 2)
// naming the flag, instead of being silently ignored.
// ---------------------------------------------------------------------------

test("draft: an unknown flag is a usage error naming the flag, no API call", async () => {
  let called = false;
  await withMock(
    () => {
      called = true;
      return { status: 202, body: {} };
    },
    async () => {
      const cap = captureConsole();
      let code;
      try {
        code = await run(["draft", "https://example.com/post", "--forcee", ...AUTH_ARGS]);
      } finally {
        cap.restore();
      }
      assert.equal(code, 2);
      assert.ok(cap.errors.join("\n").includes("--forcee"), "the error should name the unrecognized flag");
    },
  );
  assert.equal(called, false, "the API must never be called when an unknown flag is present");
});

// ASOS-60 review round 1 (security, medium): an unrecognized `--flag=value`
// token (this parser only supports the space-separated form) used to echo
// its full value — including a secret like an API key — in the "Unknown
// flag" error. `--api-key`/`--url` are consumed by cli.js's global-flag
// scan only in their `--flag value` spelling, so the `=` form for either
// falls through to here for every command's own allowlist check.
const SECRET = "sk_live_SECRETVALUE123";

test("whoami --api-key=<secret>: the secret never appears in the unknown-flag error", async () => {
  const cap = captureConsole();
  let code;
  try {
    code = await run(["whoami", `--api-key=${SECRET}`, "--url", BASE_URL]);
  } finally {
    cap.restore();
  }
  assert.equal(code, 2);
  const printed = [...cap.logs, ...cap.errors].join("\n");
  assert.ok(!printed.includes(SECRET), "the API key must never be printed");
  assert.ok(cap.errors.join("\n").includes("--api-key"), "the error should still name the flag");
});

test("draft --api-key=<secret>: the secret never appears in the unknown-flag error", async () => {
  let called = false;
  await withMock(
    () => {
      called = true;
      return { status: 202, body: {} };
    },
    async () => {
      const cap = captureConsole();
      let code;
      try {
        code = await run(["draft", "https://example.com/post", `--api-key=${SECRET}`, "--url", BASE_URL]);
      } finally {
        cap.restore();
      }
      assert.equal(code, 2);
      const printed = [...cap.logs, ...cap.errors].join("\n");
      assert.ok(!printed.includes(SECRET), "the API key must never be printed");
    },
  );
  assert.equal(called, false, "the API must never be called when the unknown flag is present");
});

test("an unrecognized flag is rejected (exit 2) for every registered command, not just draft", async () => {
  // Each command's own positional/flag requirements, so the unknown-flag
  // rejection is reached and asserted, rather than an earlier "missing
  // argument" usage error firing first.
  //
  // `search` is deliberately excluded (ASOS-60 review round 1,
  // correctness/medium): its positional argument is free-text search-query
  // content, not a fixed flag or id, so a token that merely *looks* like a
  // flag (e.g. a "--"-prefixed hashtag/heading in the text being searched
  // for) must be treated as query text, not rejected as unrecognized — see
  // the dedicated "search: a query token starting with '--' is query text"
  // test below, which asserts that behavior directly.
  const argsByCommand = {
    login: [],
    whoami: [],
    brand: [],
    draft: ["https://example.com/post"],
    submit: ["item_1"],
    approve: ["item_1", "--fingerprint", "fp_1"],
    reject: ["item_1", "--comment", "x"],
    pending: [],
    history: ["item_1"],
    schedule: ["item_1", "--at", new Date(Date.now() + 3600_000).toISOString(), "--yes"],
    publish: ["item_1", "--yes"],
    status: ["pack_1"],
    insights: [],
    list: [],
    score: ["item_1"],
    metrics: ["item_1"],
    connections: [],
    studio: ["agents"],
  };
  let called = false;
  await withMock(
    () => {
      called = true;
      return { status: 200, body: {} };
    },
    async () => {
      for (const cmd of commands) {
        if (cmd.name === "search") continue;
        called = false;
        const cap = captureConsole();
        let code;
        try {
          code = await run([cmd.name, ...(argsByCommand[cmd.name] ?? []), "--not-a-real-flag", ...AUTH_ARGS]);
        } finally {
          cap.restore();
        }
        assert.equal(code, 2, `sdm ${cmd.name} --not-a-real-flag should be a usage error`);
        assert.ok(
          cap.errors.join("\n").includes("--not-a-real-flag"),
          `sdm ${cmd.name}'s error should name the unrecognized flag`,
        );
        assert.equal(called, false, `sdm ${cmd.name} must never call the API when an unknown flag is present`);
      }
    },
  );
});

test("status: shows pack status and its items", async () => {
  await withMock(
    ({ method, pathname }) => {
      assert.equal(method, "GET");
      assert.equal(pathname, "/api/v1/packs/pack_1");
      return {
        status: 200,
        body: {
          id: "pack_1",
          title: "My pack",
          status: "ready",
          items: [{ id: "item_1", platform: "x", kind: "thread", status: "draft" }],
        },
      };
    },
    async ({ logs }) => {
      const code = await run(["status", "pack_1", ...AUTH_ARGS]);
      assert.equal(code, 0);
      assert.ok(logs.join("\n").includes("item_1"));
    },
  );
});

test("status: encodes a packId containing '/', '?', '#' into a single safe path segment", async () => {
  await withMock(
    ({ pathname }) => {
      assert.equal(pathname, "/api/v1/packs/pa%2Fck%3F%231");
      return { status: 200, body: { id: "pack?1", title: "t", status: "ready", items: [] } };
    },
    async () => {
      const code = await run(["status", "pa/ck?#1", ...AUTH_ARGS]);
      assert.equal(code, 0);
    },
  );
});

test("status: rejects '..' as a packId before making any HTTP call", async () => {
  let called = false;
  await withMock(
    () => {
      called = true;
      return { status: 200, body: {} };
    },
    async () => {
      const cap = captureConsole();
      let code;
      try {
        code = await run(["status", "..", ...AUTH_ARGS]);
      } finally {
        cap.restore();
      }
      assert.equal(code, 2);
    },
  );
  assert.equal(called, false);
});

test("metrics: encodes an itemId containing '/' into a single safe path segment", async () => {
  await withMock(
    ({ pathname }) => {
      assert.equal(pathname, "/api/v1/items/a%2Fb/metrics");
      return { status: 200, body: { support: {}, latest: null, history: [] } };
    },
    async () => {
      const code = await run(["metrics", "a/b", ...AUTH_ARGS]);
      assert.equal(code, 0);
    },
  );
});

test("publish: requires --yes/--confirm in a non-interactive session, then calls the API", async () => {
  let publishCalled = false;
  await withMock(
    ({ method, pathname, body }) => {
      publishCalled = true;
      assert.equal(method, "POST");
      assert.equal(pathname, "/api/v1/items/item_1/publish");
      assert.deepEqual(body, { connectionId: "conn_1" });
      return { status: 200, body: { id: "item_1", status: "publishing" } };
    },
    async () => {
      const code = await run(["publish", "item_1", "--connection", "conn_1", "--yes", ...AUTH_ARGS]);
      assert.equal(code, 0);
    },
  );
  assert.equal(publishCalled, true);
});

test("publish: accepts --confirm as an alias of --yes", async () => {
  let publishCalled = false;
  await withMock(
    () => {
      publishCalled = true;
      return { status: 200, body: { id: "item_1", status: "publishing" } };
    },
    async () => {
      const code = await run(["publish", "item_1", "--confirm", ...AUTH_ARGS]);
      assert.equal(code, 0);
    },
  );
  assert.equal(publishCalled, true);
});

test("publish: refuses to call the API without --yes/--confirm when stdin is not a TTY (local confirmation, not server-side approval)", async () => {
  let publishCalled = false;
  await withMock(
    () => {
      publishCalled = true;
      return { status: 200, body: {} };
    },
    async () => {
      const cap = captureConsole();
      let code;
      try {
        code = await run(["publish", "item_1", ...AUTH_ARGS]);
      } finally {
        cap.restore();
      }
      assert.equal(code, 2);
    },
  );
  assert.equal(publishCalled, false, "the API must never be called without a local confirmation");
});

// ---------------------------------------------------------------------------
// Review workflow (ASOS-57): submit / approve / reject / pending / history
// ---------------------------------------------------------------------------

test("submit: POSTs to /api/v1/items/:id/submit with no body", async () => {
  await withMock(
    ({ method, pathname, body }) => {
      assert.equal(method, "POST");
      assert.equal(pathname, "/api/v1/items/item_1/submit");
      assert.equal(body, undefined);
      return { status: 200, body: { id: "item_1", status: "pending_approval" } };
    },
    async ({ logs }) => {
      const code = await run(["submit", "item_1", ...AUTH_ARGS]);
      assert.equal(code, 0);
      assert.ok(logs.join("\n").includes("pending_approval"));
    },
  );
});

test("approve: no --fingerprint, --yes given — looks up the item BY ID (ASOS-74/75, works at any queue position), shows its content, and forwards its contentFingerprint", async () => {
  await withMock(
    ({ method, pathname, searchParams, body }) => {
      if (pathname === "/api/v1/items/pending") {
        assert.equal(method, "GET");
        assert.equal(searchParams.get("id"), "item_1", "must look up by id, not scan the unfiltered queue");
        return {
          status: 200,
          body: {
            items: [
              { id: "item_1", projectId: "p1", platform: "x", kind: "post", content: "the reviewed content", contentFingerprint: "fp_abc", submittedBy: "u1", submittedAt: 1 },
            ],
            nextCursor: null,
            total: 1,
          },
        };
      }
      assert.equal(pathname, "/api/v1/items/item_1/approve");
      assert.deepEqual(body, { expectedContentHash: "fp_abc" });
      return { status: 200, body: { id: "item_1", status: "draft" } };
    },
    async ({ logs }) => {
      const code = await run(["approve", "item_1", "--yes", ...AUTH_ARGS]);
      assert.equal(code, 0);
      const printed = logs.join("\n");
      assert.ok(printed.includes("the reviewed content"), "the exact content being approved must be shown");
      assert.ok(printed.includes("fp_abc"), "the fingerprint being bound must be shown");
    },
  );
});

test("approve: no --fingerprint, --yes, --json — stdout is a single parseable JSON document (no content/fingerprint preview text mixed in)", async () => {
  await withMock(
    ({ pathname }) => {
      if (pathname === "/api/v1/items/pending") {
        return {
          status: 200,
          body: {
            items: [
              { id: "item_1", projectId: "p1", platform: "x", kind: "post", content: "the reviewed content", contentFingerprint: "fp_abc", submittedBy: "u1", submittedAt: 1 },
            ],
          },
        };
      }
      return { status: 200, body: { id: "item_1", status: "draft" } };
    },
    async ({ logs, errors }) => {
      const code = await run(["approve", "item_1", "--yes", "--json", ...AUTH_ARGS]);
      assert.equal(code, 0);
      const stdout = logs.join("\n");
      assert.doesNotThrow(() => JSON.parse(stdout), `--json stdout must parse as JSON; got:\n${stdout}`);
      const parsed = JSON.parse(stdout);
      assert.deepEqual(parsed, { id: "item_1", status: "draft" });
      // ASOS-57 review round 3: the human still sees exactly what is being
      // approved — on stderr, so stdout stays pure JSON.
      const stderr = errors.join("\n");
      assert.ok(stderr.includes("the reviewed content"), "--json must still show the content being approved (on stderr)");
      assert.ok(stderr.includes("fp_abc"), "--json must still show the fingerprint being bound (on stderr)");
    },
  );
});

test("approve: no --fingerprint, non-TTY, no --yes/--confirm, --json — the content preview never reaches stdout ahead of the refusal", async () => {
  let approveCalled = false;
  await withMock(
    ({ pathname }) => {
      if (pathname === "/api/v1/items/pending") {
        return {
          status: 200,
          body: {
            items: [
              { id: "item_1", projectId: "p1", platform: "x", kind: "post", content: "the reviewed content", contentFingerprint: "fp_abc", submittedBy: "u1", submittedAt: 1 },
            ],
          },
        };
      }
      approveCalled = true;
      return { status: 200, body: { id: "item_1", status: "draft" } };
    },
    async () => {
      const cap = captureConsole();
      let code;
      try {
        code = await run(["approve", "item_1", "--json", ...AUTH_ARGS]);
      } finally {
        cap.restore();
      }
      assert.equal(code, 2);
      assert.equal(cap.logs.join("\n"), "", "no content/fingerprint preview should reach stdout in --json mode");
    },
  );
  assert.equal(approveCalled, false);
});

test("approve: no --fingerprint, non-TTY, no --yes/--confirm — refuses (exit 2) without ever calling approve", async () => {
  let approveCalled = false;
  await withMock(
    ({ pathname }) => {
      if (pathname === "/api/v1/items/pending") {
        return {
          status: 200,
          body: {
            items: [
              { id: "item_1", projectId: "p1", platform: "x", kind: "post", content: "the reviewed content", contentFingerprint: "fp_abc", submittedBy: "u1", submittedAt: 1 },
            ],
          },
        };
      }
      approveCalled = true;
      return { status: 200, body: { id: "item_1", status: "draft" } };
    },
    async () => {
      const cap = captureConsole();
      let code;
      try {
        code = await run(["approve", "item_1", ...AUTH_ARGS]);
      } finally {
        cap.restore();
      }
      assert.equal(code, 2);
    },
  );
  assert.equal(approveCalled, false, "approve must never be sent without an explicit local confirmation of the reviewed content");
});

test("approve: --fingerprint explicitly given skips the pending-queue lookup and the confirmation prompt entirely", async () => {
  let pendingCalled = false;
  await withMock(
    ({ pathname, body }) => {
      if (pathname === "/api/v1/items/pending") {
        pendingCalled = true;
        return { status: 200, body: { items: [] } };
      }
      assert.equal(pathname, "/api/v1/items/item_1/approve");
      assert.deepEqual(body, { expectedContentHash: "explicit_fp", comment: "looks good" });
      return { status: 200, body: { id: "item_1", status: "draft" } };
    },
    async () => {
      // No --yes/--confirm passed: an explicit --fingerprint must not need
      // (or trigger) the interactive/non-TTY confirmation gate at all.
      const code = await run(["approve", "item_1", "--fingerprint", "explicit_fp", "--comment", "looks good", ...AUTH_ARGS]);
      assert.equal(code, 0);
    },
  );
  assert.equal(pendingCalled, false, "an explicit --fingerprint must skip the pending lookup");
});

test("approve: --fingerprint \"\" (empty value) is a usage error, not a silent unbound approve", async () => {
  let called = false;
  await withMock(
    () => {
      called = true;
      return { status: 200, body: {} };
    },
    async () => {
      const cap = captureConsole();
      let code;
      try {
        code = await run(["approve", "item_1", "--fingerprint", "", ...AUTH_ARGS]);
      } finally {
        cap.restore();
      }
      assert.equal(code, 2);
    },
  );
  assert.equal(called, false, "no API call should be made for an empty --fingerprint");
});

test("approve: item not found in the pending queue — refuses (exit 2), never calls approve", async () => {
  let approveCalled = false;
  await withMock(
    ({ pathname }) => {
      if (pathname === "/api/v1/items/pending") {
        return { status: 200, body: { items: [] } };
      }
      approveCalled = true;
      return { status: 200, body: { id: "item_1", status: "draft" } };
    },
    async () => {
      const cap = captureConsole();
      let code;
      try {
        code = await run(["approve", "item_1", "--yes", ...AUTH_ARGS]);
      } finally {
        cap.restore();
      }
      assert.equal(code, 2);
    },
  );
  assert.equal(approveCalled, false, "an item with no reviewed content to bind to must never be approved unbound");
});

// Review round 1, security/medium: the by-id lookup used to bind to
// `(res.items ?? [])[0]` unconditionally — whatever item the response
// listed first — without checking it was actually the requested id. A
// server that ignores `?id=` (predates ASOS-74, a self-hosted --url, or a
// future id-mode filtering bug) would return the unfiltered first page;
// the CLI would show item Y's content, get it confirmed, and bind the
// approval to item X regardless.
test("approve: the pending lookup returns a DIFFERENT item's row (server ignored ?id=) — refuses (exit 2), never approves the requested item unbound", async () => {
  let approveCalled = false;
  await withMock(
    ({ pathname, searchParams }) => {
      if (pathname === "/api/v1/items/pending") {
        assert.equal(searchParams.get("id"), "item_target");
        return {
          status: 200,
          body: {
            items: [
              { id: "item_OTHER", projectId: "p1", platform: "x", kind: "post", content: "harmless other post", contentFingerprint: "fp_OTHER", submittedBy: "u1", submittedAt: 1 },
            ],
            nextCursor: null,
            total: 1,
          },
        };
      }
      approveCalled = true;
      return { status: 200, body: { id: "item_target", status: "draft" } };
    },
    async () => {
      const cap = captureConsole();
      let code;
      try {
        code = await run(["approve", "item_target", "--yes", ...AUTH_ARGS]);
      } finally {
        cap.restore();
      }
      assert.equal(code, 2);
    },
  );
  assert.equal(approveCalled, false, "must never bind item_target's approval to a different item's fingerprint");
});

test("approve: a failed pending lookup (e.g. 403, not OWNER/ADMIN, or a 5xx) is a hard error — never swallowed into an unbound approve", async () => {
  let approveCalled = false;
  await withMock(
    ({ pathname }) => {
      if (pathname === "/api/v1/items/pending") {
        return { status: 403, body: { error: "only an OWNER or ADMIN can view the review queue" } };
      }
      approveCalled = true;
      return { status: 200, body: { id: "item_1", status: "draft" } };
    },
    async ({ errors }) => {
      const code = await run(["approve", "item_1", "--yes", ...AUTH_ARGS]);
      assert.equal(code, 2);
      assert.ok(errors.join("\n").includes("only an OWNER or ADMIN can view the review queue"));
    },
  );
  assert.equal(approveCalled, false, "a failed lookup must never fall back to an unbound approve");
});

test("approve: a 403 from the approve call itself still surfaces as an API error", async () => {
  await withMock(
    ({ pathname }) => {
      if (pathname === "/api/v1/items/pending") {
        return {
          status: 200,
          body: {
            items: [
              { id: "item_1", projectId: "p1", platform: "x", kind: "post", content: "the reviewed content", contentFingerprint: "fp_abc", submittedBy: "u1", submittedAt: 1 },
            ],
          },
        };
      }
      return { status: 403, body: { error: "only an OWNER or ADMIN can approve content" } };
    },
    async ({ errors }) => {
      const code = await run(["approve", "item_1", "--yes", ...AUTH_ARGS]);
      assert.equal(code, 1);
      assert.ok(errors.join("\n").includes("only an OWNER or ADMIN can approve content"));
    },
  );
});

test("reject: requires --comment before even considering a fingerprint lookup", async () => {
  const cap = captureConsole();
  let usageCode;
  try {
    usageCode = await run(["reject", "item_1", ...AUTH_ARGS]);
  } finally {
    cap.restore();
  }
  assert.equal(usageCode, 2, "reject without --comment must be a usage error, no API call");
});

test("reject: a blank --comment is treated the same as a missing one (usage error, no API call)", async () => {
  let called = false;
  await withMock(
    () => {
      called = true;
      return { status: 200, body: {} };
    },
    async () => {
      const cap = captureConsole();
      let code;
      try {
        code = await run(["reject", "item_1", "--comment", "   ", ...AUTH_ARGS]);
      } finally {
        cap.restore();
      }
      assert.equal(code, 2);
    },
  );
  assert.equal(called, false);
});

// ASOS-74/75: reject now binds the exact same way approve does — a by-id
// lookup (GET /api/v1/items/pending?id=<id>, finds an item at any queue
// position) plus a local confirmation, unless --fingerprint is given
// explicitly, then sends expectedContentHash on the reject POST.

test("reject: no --fingerprint, --yes given — looks up the item BY ID, shows its content, and forwards its contentFingerprint as expectedContentHash", async () => {
  await withMock(
    ({ method, pathname, searchParams, body }) => {
      if (pathname === "/api/v1/items/pending") {
        assert.equal(method, "GET");
        assert.equal(searchParams.get("id"), "item_1", "must look up by id, not scan the unfiltered queue");
        return {
          status: 200,
          body: {
            items: [{ id: "item_1", projectId: "p1", platform: "x", kind: "post", content: "the reviewed content", contentFingerprint: "fp_abc", submittedBy: "u1", submittedAt: 1 }],
            nextCursor: null,
            total: 1,
          },
        };
      }
      assert.equal(pathname, "/api/v1/items/item_1/reject");
      assert.deepEqual(body, { comment: "needs a stronger hook", expectedContentHash: "fp_abc" });
      return { status: 200, body: { id: "item_1", status: "draft" } };
    },
    async ({ logs }) => {
      const code = await run(["reject", "item_1", "--comment", "needs a stronger hook", "--yes", ...AUTH_ARGS]);
      assert.equal(code, 0);
      const printed = logs.join("\n");
      assert.ok(printed.includes("the reviewed content"), "the exact content being rejected must be shown");
      assert.ok(printed.includes("fp_abc"), "the fingerprint being bound must be shown");
    },
  );
});

test("reject: no --fingerprint, --yes, --json — stdout is a single parseable JSON document (preview on stderr)", async () => {
  await withMock(
    ({ pathname }) => {
      if (pathname === "/api/v1/items/pending") {
        return {
          status: 200,
          body: { items: [{ id: "item_1", projectId: "p1", platform: "x", kind: "post", content: "the reviewed content", contentFingerprint: "fp_abc", submittedBy: "u1", submittedAt: 1 }], nextCursor: null, total: 1 },
        };
      }
      return { status: 200, body: { id: "item_1", status: "draft" } };
    },
    async ({ logs, errors }) => {
      const code = await run(["reject", "item_1", "--comment", "x", "--yes", "--json", ...AUTH_ARGS]);
      assert.equal(code, 0);
      const stdout = logs.join("\n");
      assert.doesNotThrow(() => JSON.parse(stdout), `--json stdout must parse as JSON; got:\n${stdout}`);
      assert.deepEqual(JSON.parse(stdout), { id: "item_1", status: "draft" });
      const stderr = errors.join("\n");
      assert.ok(stderr.includes("the reviewed content"), "--json must still show the content being rejected (on stderr)");
      assert.ok(stderr.includes("fp_abc"), "--json must still show the fingerprint being bound (on stderr)");
    },
  );
});

test("reject: no --fingerprint, non-TTY, no --yes/--confirm — refuses (exit 2) without ever calling reject", async () => {
  let rejectCalled = false;
  await withMock(
    ({ pathname }) => {
      if (pathname === "/api/v1/items/pending") {
        return {
          status: 200,
          body: { items: [{ id: "item_1", projectId: "p1", platform: "x", kind: "post", content: "the reviewed content", contentFingerprint: "fp_abc", submittedBy: "u1", submittedAt: 1 }], nextCursor: null, total: 1 },
        };
      }
      rejectCalled = true;
      return { status: 200, body: { id: "item_1", status: "draft" } };
    },
    async () => {
      const cap = captureConsole();
      let code;
      try {
        code = await run(["reject", "item_1", "--comment", "x", ...AUTH_ARGS]);
      } finally {
        cap.restore();
      }
      assert.equal(code, 2);
    },
  );
  assert.equal(rejectCalled, false, "reject must never be sent without an explicit local confirmation of the reviewed content");
});

test("reject: --fingerprint explicitly given skips the by-id lookup and the confirmation prompt entirely", async () => {
  let pendingCalled = false;
  await withMock(
    ({ pathname, body }) => {
      if (pathname === "/api/v1/items/pending") {
        pendingCalled = true;
        return { status: 200, body: { items: [], nextCursor: null, total: 0 } };
      }
      assert.equal(pathname, "/api/v1/items/item_1/reject");
      assert.deepEqual(body, { comment: "needs a stronger hook", expectedContentHash: "explicit_fp" });
      return { status: 200, body: { id: "item_1", status: "draft" } };
    },
    async () => {
      const code = await run(["reject", "item_1", "--comment", "needs a stronger hook", "--fingerprint", "explicit_fp", ...AUTH_ARGS]);
      assert.equal(code, 0);
    },
  );
  assert.equal(pendingCalled, false, "an explicit --fingerprint must skip the by-id lookup");
});

test("reject: --fingerprint \"\" (empty value) is a usage error, not a silent unbound reject", async () => {
  let called = false;
  await withMock(
    () => {
      called = true;
      return { status: 200, body: {} };
    },
    async () => {
      const cap = captureConsole();
      let code;
      try {
        code = await run(["reject", "item_1", "--comment", "x", "--fingerprint", "", ...AUTH_ARGS]);
      } finally {
        cap.restore();
      }
      assert.equal(code, 2);
    },
  );
  assert.equal(called, false, "no API call should be made for an empty --fingerprint");
});

test("reject: item not currently pending (by-id lookup empty) — refuses (exit 2), never calls reject", async () => {
  let rejectCalled = false;
  await withMock(
    ({ pathname }) => {
      if (pathname === "/api/v1/items/pending") {
        return { status: 200, body: { items: [], nextCursor: null, total: 0 } };
      }
      rejectCalled = true;
      return { status: 200, body: { id: "item_1", status: "draft" } };
    },
    async () => {
      const cap = captureConsole();
      let code;
      try {
        code = await run(["reject", "item_1", "--comment", "x", "--yes", ...AUTH_ARGS]);
      } finally {
        cap.restore();
      }
      assert.equal(code, 2);
    },
  );
  assert.equal(rejectCalled, false, "an item with no reviewed content to bind to must never be rejected unbound");
});

// Review round 1, security/medium — same fix as the approve test above,
// via the same shared pendingLookup.js helper.
test("reject: the pending lookup returns a DIFFERENT item's row (server ignored ?id=) — refuses (exit 2), never rejects the requested item unbound", async () => {
  let rejectCalled = false;
  await withMock(
    ({ pathname, searchParams }) => {
      if (pathname === "/api/v1/items/pending") {
        assert.equal(searchParams.get("id"), "item_target");
        return {
          status: 200,
          body: {
            items: [
              { id: "item_OTHER", projectId: "p1", platform: "x", kind: "post", content: "harmless other post", contentFingerprint: "fp_OTHER", submittedBy: "u1", submittedAt: 1 },
            ],
            nextCursor: null,
            total: 1,
          },
        };
      }
      rejectCalled = true;
      return { status: 200, body: { id: "item_target", status: "draft" } };
    },
    async () => {
      const cap = captureConsole();
      let code;
      try {
        code = await run(["reject", "item_target", "--comment", "needs work", "--yes", ...AUTH_ARGS]);
      } finally {
        cap.restore();
      }
      assert.equal(code, 2);
    },
  );
  assert.equal(rejectCalled, false, "must never bind item_target's rejection to a different item's fingerprint");
});

test("reject: a failed by-id lookup (e.g. 403, or a 5xx) is a hard error — never swallowed into an unbound reject", async () => {
  let rejectCalled = false;
  await withMock(
    ({ pathname }) => {
      if (pathname === "/api/v1/items/pending") {
        return { status: 403, body: { error: "only an OWNER or ADMIN can view the review queue" } };
      }
      rejectCalled = true;
      return { status: 200, body: { id: "item_1", status: "draft" } };
    },
    async ({ errors }) => {
      const code = await run(["reject", "item_1", "--comment", "x", "--yes", ...AUTH_ARGS]);
      assert.equal(code, 2);
      assert.ok(errors.join("\n").includes("only an OWNER or ADMIN can view the review queue"));
    },
  );
  assert.equal(rejectCalled, false, "a failed lookup must never fall back to an unbound reject");
});

test("reject: a 409 from the reject call itself (stale expectedContentHash) still surfaces as an API error", async () => {
  await withMock(
    ({ pathname }) => {
      if (pathname === "/api/v1/items/pending") {
        return {
          status: 200,
          body: { items: [{ id: "item_1", projectId: "p1", platform: "x", kind: "post", content: "the reviewed content", contentFingerprint: "fp_abc", submittedBy: "u1", submittedAt: 1 }], nextCursor: null, total: 1 },
        };
      }
      return { status: 409, body: { error: "the item's content has changed since you reviewed it" } };
    },
    async ({ errors }) => {
      const code = await run(["reject", "item_1", "--comment", "x", "--yes", ...AUTH_ARGS]);
      assert.equal(code, 1);
      assert.ok(errors.join("\n").includes("content has changed"));
    },
  );
});

// ---------------------------------------------------------------------------
// Review round 1, tests/medium: the interactive TTY branch of
// resolvePendingFingerprint()/confirmLocally() — a human actually answering
// the y/N prompt — had zero coverage via `sdm approve`/`sdm reject`
// (confirm.test.js covers confirmLocally() in isolation, not this
// end-to-end path). A mutation check (removing the `if (!result.confirmed)
// return 0` guard in reject.js, so a declined confirmation fell through to
// an unbound reject) passed all 134 pre-existing tests, confirming the gap.
// ---------------------------------------------------------------------------

test("approve: no --fingerprint, on a TTY, answering 'n' declines locally — never calls approve", async () => {
  let approveCalled = false;
  await withMock(
    ({ pathname }) => {
      if (pathname === "/api/v1/items/pending") {
        return {
          status: 200,
          body: { items: [{ id: "item_1", projectId: "p1", platform: "x", kind: "post", content: "the reviewed content", contentFingerprint: "fp_abc", submittedBy: "u1", submittedAt: 1 }], nextCursor: null, total: 1 },
        };
      }
      approveCalled = true;
      return { status: 200, body: { id: "item_1", status: "draft" } };
    },
    async ({ logs }) => {
      const code = await withTTYAnswer("n\n", () => run(["approve", "item_1", ...AUTH_ARGS]));
      assert.equal(code, 0, "a declined confirmation is not an error");
      assert.ok(logs.join("\n").includes("Not confirmed; nothing approved."));
    },
  );
  assert.equal(approveCalled, false, "declining the TTY prompt must never approve");
});

test("approve: no --fingerprint, on a TTY, answering 'y' approves using the looked-up fingerprint", async () => {
  await withMock(
    ({ pathname, body }) => {
      if (pathname === "/api/v1/items/pending") {
        return {
          status: 200,
          body: { items: [{ id: "item_1", projectId: "p1", platform: "x", kind: "post", content: "the reviewed content", contentFingerprint: "fp_abc", submittedBy: "u1", submittedAt: 1 }], nextCursor: null, total: 1 },
        };
      }
      assert.deepEqual(body, { expectedContentHash: "fp_abc" });
      return { status: 200, body: { id: "item_1", status: "draft" } };
    },
    async ({ logs }) => {
      const code = await withTTYAnswer("y\n", () => run(["approve", "item_1", ...AUTH_ARGS]));
      assert.equal(code, 0);
      assert.ok(logs.join("\n").includes("Approved."));
    },
  );
});

test("reject: no --fingerprint, on a TTY, answering 'n' declines locally — never calls reject", async () => {
  let rejectCalled = false;
  await withMock(
    ({ pathname }) => {
      if (pathname === "/api/v1/items/pending") {
        return {
          status: 200,
          body: { items: [{ id: "item_1", projectId: "p1", platform: "x", kind: "post", content: "the reviewed content", contentFingerprint: "fp_abc", submittedBy: "u1", submittedAt: 1 }], nextCursor: null, total: 1 },
        };
      }
      rejectCalled = true;
      return { status: 200, body: { id: "item_1", status: "draft" } };
    },
    async ({ logs }) => {
      const code = await withTTYAnswer("n\n", () => run(["reject", "item_1", "--comment", "needs work", ...AUTH_ARGS]));
      assert.equal(code, 0, "a declined confirmation is not an error");
      assert.ok(logs.join("\n").includes("Not confirmed; nothing rejected."));
    },
  );
  assert.equal(rejectCalled, false, "declining the TTY prompt must never reject");
});

test("reject: no --fingerprint, on a TTY, answering 'y' rejects using the looked-up fingerprint", async () => {
  await withMock(
    ({ pathname, body }) => {
      if (pathname === "/api/v1/items/pending") {
        return {
          status: 200,
          body: { items: [{ id: "item_1", projectId: "p1", platform: "x", kind: "post", content: "the reviewed content", contentFingerprint: "fp_abc", submittedBy: "u1", submittedAt: 1 }], nextCursor: null, total: 1 },
        };
      }
      assert.deepEqual(body, { comment: "needs work", expectedContentHash: "fp_abc" });
      return { status: 200, body: { id: "item_1", status: "draft" } };
    },
    async () => {
      const code = await withTTYAnswer("y\n", () => run(["reject", "item_1", "--comment", "needs work", ...AUTH_ARGS]));
      assert.equal(code, 0);
    },
  );
});

test("pending: lists the review queue and shows the total (ASOS-74/75)", async () => {
  await withMock(
    ({ method, pathname, searchParams }) => {
      assert.equal(method, "GET");
      assert.equal(pathname, "/api/v1/items/pending");
      assert.equal(searchParams.has("limit"), false);
      assert.equal(searchParams.has("cursor"), false);
      return {
        status: 200,
        body: {
          items: [
            { id: "item_1", projectId: "p1", platform: "x", kind: "post", content: "{}", contentFingerprint: "fp1", submittedBy: "u1", submittedAt: 1700000000000 },
          ],
          nextCursor: null,
          total: 1,
        },
      };
    },
    async ({ logs }) => {
      const code = await run(["pending", ...AUTH_ARGS]);
      assert.equal(code, 0);
      const printed = logs.join("\n");
      assert.ok(printed.includes("item_1"));
      assert.ok(printed.includes("Pending review: showing 1 of 1"));
    },
  );
});

test("pending: --limit and --cursor are forwarded as query params (one page, not followed)", async () => {
  await withMock(
    ({ pathname, searchParams }) => {
      assert.equal(pathname, "/api/v1/items/pending");
      assert.equal(searchParams.get("limit"), "50");
      assert.equal(searchParams.get("cursor"), "cur_1");
      return { status: 200, body: { items: [], nextCursor: "cur_2", total: 205 } };
    },
    async ({ calls, logs }) => {
      const code = await run(["pending", "--limit", "50", "--cursor", "cur_1", ...AUTH_ARGS]);
      assert.equal(code, 0);
      assert.equal(calls.length, 1, "without --all, only one page is fetched");
      assert.ok(logs.join("\n").includes("showing 0 of 205"));
    },
  );
});

test("pending --json includes nextCursor and total", async () => {
  await withMock(
    () => ({ status: 200, body: { items: [], nextCursor: "cur_2", total: 205 } }),
    async ({ logs }) => {
      const code = await run(["pending", "--json", ...AUTH_ARGS]);
      assert.equal(code, 0);
      const parsed = JSON.parse(logs.join("\n"));
      assert.equal(parsed.nextCursor, "cur_2");
      assert.equal(parsed.total, 205);
    },
  );
});

test("pending --all follows every page (3-page fake) and prints the combined queue", async () => {
  const pages = {
    "": { items: [{ id: "i1", projectId: "p1", platform: "x", kind: "post", content: "a", contentFingerprint: "f1", submittedBy: null, submittedAt: 1 }], nextCursor: "cur_2", total: 3 },
    cur_2: { items: [{ id: "i2", projectId: "p1", platform: "x", kind: "post", content: "b", contentFingerprint: "f2", submittedBy: null, submittedAt: 2 }], nextCursor: "cur_3", total: 3 },
    cur_3: { items: [{ id: "i3", projectId: "p1", platform: "x", kind: "post", content: "c", contentFingerprint: "f3", submittedBy: null, submittedAt: 3 }], nextCursor: null, total: 3 },
  };
  await withMock(
    ({ searchParams }) => ({ status: 200, body: pages[searchParams.get("cursor") ?? ""] }),
    async ({ calls, logs }) => {
      const code = await run(["pending", "--all", "--json", ...AUTH_ARGS]);
      assert.equal(code, 0);
      assert.equal(calls.length, 3, "--all must follow every page to the end");
      const parsed = JSON.parse(logs.join("\n"));
      assert.deepEqual(parsed.items.map((i) => i.id), ["i1", "i2", "i3"]);
      assert.equal(parsed.nextCursor, null, "fully followed — no page left");
      assert.equal(parsed.total, 3);
    },
  );
});

// Review round 1, ux/medium: `--cursor` with no following value parses as
// the boolean `true` (flags.js's value-if-present-else-true rule), and used
// to be silently coerced to "no cursor" — re-fetching page 1 with no error,
// exactly the paging-went-wrong case a scripted/agent caller most needs a
// hard signal for.
test("pending: --cursor with no value is a usage error (exit 2), not a silent restart from page 1", async () => {
  let called = false;
  await withMock(
    () => {
      called = true;
      return { status: 200, body: { items: [], nextCursor: null, total: 0 } };
    },
    async () => {
      const cap = captureConsole();
      let code;
      try {
        code = await run(["pending", "--cursor", ...AUTH_ARGS]);
      } finally {
        cap.restore();
      }
      assert.equal(code, 2);
    },
  );
  assert.equal(called, false, "a malformed --cursor must never silently page from the start");
});

// Review round 1, security/medium (minor items list): --all must not loop
// forever if the server returns a nextCursor it already returned earlier
// (a paging bug), rather than silently re-fetching the same page forever.
test("pending --all: a server nextCursor that doesn't advance is refused instead of looping forever", async () => {
  await withMock(
    () => ({ status: 200, body: { items: [{ id: "i1", projectId: "p1", platform: "x", kind: "post", content: "a", contentFingerprint: "f1", submittedBy: null, submittedAt: 1 }], nextCursor: "cur_loop", total: 99 } }),
    async () => {
      const cap = captureConsole();
      let code;
      try {
        code = await run(["pending", "--all", "--json", ...AUTH_ARGS]);
      } finally {
        cap.restore();
      }
      assert.equal(code, 2, "must refuse rather than loop forever on a non-advancing cursor");
    },
  );
});

// Review round 2, security (minor items list): the non-advancing-cursor
// UsageError above interpolates the server's `total` (and `items.length`)
// straight into its message, and cli.js prints a UsageError's .message
// unsanitized (same class of bug as the ASOS-60 "draft --variant" case
// above — `sanitizeText` wraps every *other* server-controlled value in
// this file). A malicious/misbehaving server could smuggle ANSI/control
// bytes into `total` this way. Mutation-checked: removing the
// `sanitizeText(...)` wrapper around `total`/`items.length` in pending.js's
// repeated-cursor UsageError turns this test red (the raw ESC byte reaches
// the printed message); restoring it is green again.
test("pending --all: a server-controlled `total` in the non-advancing-cursor error is sanitized", async () => {
  const weirdTotal = "99\u001b[31m PWNED";
  await withMock(
    () => ({
      status: 200,
      body: {
        items: [{ id: "i1", projectId: "p1", platform: "x", kind: "post", content: "a", contentFingerprint: "f1", submittedBy: null, submittedAt: 1 }],
        nextCursor: "cur_loop",
        total: weirdTotal,
      },
    }),
    async () => {
      const cap = captureConsole();
      let code;
      try {
        code = await run(["pending", "--all", "--json", ...AUTH_ARGS]);
      } finally {
        cap.restore();
      }
      assert.equal(code, 2);
      const printed = cap.errors.join("\n");
      assert.ok(!printed.includes("\u001b"), "the raw ESC byte from the server's `total` must not reach the terminal");
      assert.ok(printed.includes("refusing to loop forever"), "the error should still explain the refusal");
    },
  );
});

test("history: shows an item's approval trail", async () => {
  await withMock(
    ({ method, pathname }) => {
      assert.equal(method, "GET");
      assert.equal(pathname, "/api/v1/items/item_1/approval-history");
      return {
        status: 200,
        body: { history: [{ id: "h1", actorId: "u1", action: "submit", comment: null, createdAt: 1700000000000 }] },
      };
    },
    async ({ logs }) => {
      const code = await run(["history", "item_1", ...AUTH_ARGS]);
      assert.equal(code, 0);
      assert.ok(logs.join("\n").includes("submit"));
    },
  );
});

test("schedule: requires a future --at, requires --yes/--confirm, and sends scheduledAt as epoch ms", async () => {
  const futureIso = new Date(Date.now() + 60 * 60 * 1000).toISOString();
  await withMock(
    ({ method, pathname, body }) => {
      assert.equal(method, "POST");
      assert.equal(pathname, "/api/v1/items/item_1/publish");
      assert.equal(typeof body.scheduledAt, "number");
      assert.ok(body.scheduledAt > Date.now());
      return { status: 200, body: { id: "item_1", status: "scheduled", scheduledAt: body.scheduledAt } };
    },
    async () => {
      const code = await run(["schedule", "item_1", "--at", futureIso, "--yes", ...AUTH_ARGS]);
      assert.equal(code, 0);
    },
  );
});

test("schedule: refuses to call the API without --yes/--confirm when stdin is not a TTY", async () => {
  const futureIso = new Date(Date.now() + 60 * 60 * 1000).toISOString();
  let called = false;
  await withMock(
    () => {
      called = true;
      return { status: 200, body: {} };
    },
    async () => {
      const cap = captureConsole();
      let code;
      try {
        code = await run(["schedule", "item_1", "--at", futureIso, ...AUTH_ARGS]);
      } finally {
        cap.restore();
      }
      assert.equal(code, 2);
    },
  );
  assert.equal(called, false, "the API must never be called without a local confirmation");
});

test("schedule: rejects a past --at with a usage error and never calls the API", async () => {
  let called = false;
  await withMock(
    () => {
      called = true;
      return { status: 200, body: {} };
    },
    async () => {
      const code = await run(["schedule", "item_1", "--at", "2000-01-01T00:00:00Z", "--yes", ...AUTH_ARGS]);
      assert.equal(code, 2);
    },
  );
  assert.equal(called, false);
});

test("schedule: missing --at is a usage error", async () => {
  const code = await run(["schedule", "item_1", "--yes", ...AUTH_ARGS]);
  assert.equal(code, 2);
});

test("publish/schedule --help text describes only a local confirmation, not a server-side approval guarantee", async () => {
  // Static guard against regressions: neither command's documented options
  // should claim a bypass-proof "approval" guarantee the server doesn't
  // enforce yet (see ASOS-23), nor document an undocumented escape hatch.
  const forbidden = /--force\b|--skip-approval|--no-approve|--auto-?publish|no flag[^.]*bypasses approval/i;
  const { commands } = await import("../src/commands/index.js");
  for (const name of ["schedule", "publish"]) {
    const cmd = commands.find((c) => c.name === name);
    assert.ok(cmd, `command ${name} should exist`);
    assert.doesNotMatch(cmd.help, forbidden, `sdm ${name} --help must not overclaim an approval guarantee`);
    assert.match(cmd.help, /local/i, `sdm ${name} --help should describe the confirmation as local-only`);
  }
});

test("insights: prints the performance/goals/memories summary", async () => {
  await withMock(
    ({ method, pathname }) => {
      assert.equal(method, "GET");
      assert.equal(pathname, "/api/v1/insights");
      return {
        status: 200,
        body: {
          performance: { totalPublished: 4 },
          goals: [{ goal: { name: "Grow X", metric: "views" }, current: 10, target: 100, pct: 10 }],
          memories: [{ id: "m1" }],
          generatedAt: "2026-09-23T00:00:00.000Z",
        },
      };
    },
    async ({ logs }) => {
      const code = await run(["insights", ...AUTH_ARGS]);
      assert.equal(code, 0);
      const printed = logs.join("\n");
      assert.ok(printed.includes("Grow X"));
      assert.ok(printed.includes("Assistant memories: 1"));
    },
  );
});

test("brand: lists voices in a table with a default marker", async () => {
  await withMock(
    () => ({
      status: 200,
      body: { voices: [{ id: "v1", name: "Friendly", isDefault: true }, { id: "v2", name: "Formal", isDefault: false }] },
    }),
    async ({ logs }) => {
      const code = await run(["brand", ...AUTH_ARGS]);
      assert.equal(code, 0);
      const printed = logs.join("\n");
      assert.ok(printed.includes("Friendly"));
      assert.ok(printed.includes("Formal"));
    },
  );
});

test("connections: lists configured destinations", async () => {
  await withMock(
    ({ pathname }) => {
      assert.equal(pathname, "/api/v1/connections");
      return { status: 200, body: { connections: [{ id: "c1", platform: "x", label: "Main", status: "live" }] } };
    },
    async ({ logs }) => {
      const code = await run(["connections", ...AUTH_ARGS]);
      assert.equal(code, 0);
      assert.ok(logs.join("\n").includes("Main"));
    },
  );
});

test("score: enqueues by default, checks latest with --check", async () => {
  await withMock(
    ({ method, pathname }) => {
      assert.equal(method, "POST");
      assert.equal(pathname, "/api/v1/items/item_1/score");
      return { status: 200, body: { jobId: "job_1" } };
    },
    async () => {
      const code = await run(["score", "item_1", ...AUTH_ARGS]);
      assert.equal(code, 0);
    },
  );

  await withMock(
    ({ method, pathname }) => {
      assert.equal(method, "GET");
      assert.equal(pathname, "/api/v1/items/item_1/score");
      return { status: 200, body: { score: null } };
    },
    async () => {
      const code = await run(["score", "item_1", "--check", ...AUTH_ARGS]);
      assert.equal(code, 0);
    },
  );
});

// ASOS-60 review round 1 (ux, medium): score.js's migration to the shared
// parseFlags(allowed: ["check"]) broke `sdm score --check <itemId>` (flag
// BEFORE the positional) — the ad hoc pre-ASOS-60 parser was order
// independent, but without `boolean: ["check"]`, parseFlags consumed
// "item_1" as --check's *value* instead of leaving it as the positional,
// so the command threw a UsageError (exit 2) instead of running the check.
test("score: --check works whether it comes before or after the itemId", async () => {
  await withMock(
    ({ method, pathname }) => {
      assert.equal(method, "GET");
      assert.equal(pathname, "/api/v1/items/item_1/score");
      return { status: 200, body: { score: null } };
    },
    async () => {
      const code = await run(["score", "--check", "item_1", ...AUTH_ARGS]);
      assert.equal(code, 0);
    },
  );
});

test("metrics: fetches post-publish metrics for an item", async () => {
  await withMock(
    ({ pathname }) => {
      assert.equal(pathname, "/api/v1/items/item_1/metrics");
      return { status: 200, body: { support: {}, latest: null, history: [] } };
    },
    async () => {
      const code = await run(["metrics", "item_1", ...AUTH_ARGS]);
      assert.equal(code, 0);
    },
  );
});

test("search: sends q, type, and limit as query params", async () => {
  await withMock(
    ({ pathname, searchParams }) => {
      assert.equal(pathname, "/api/v1/search");
      assert.equal(searchParams.get("q"), "async programming");
      assert.equal(searchParams.get("type"), "items");
      assert.equal(searchParams.get("limit"), "5");
      return { status: 200, body: { results: [] } };
    },
    async () => {
      const code = await run(["search", "async", "programming", "--type", "items", "--limit", "5", ...AUTH_ARGS]);
      assert.equal(code, 0);
    },
  );
});

// ASOS-60 review round 1 (correctness, medium): switching `search` to the
// shared allowlisted parseFlags() regressed full-text search for query text
// that happens to contain a "--"-looking token — the query is arbitrary
// user content (e.g. a caption mentioning a flag, or a "--"-prefixed
// hashtag/heading), not a fixed set of flags/ids, so blanket unknown-flag
// rejection isn't safe here. Verified against the pre-ASOS-60 implementation
// (`args.filter`-based scan), which handled this token as plain query text.
test("search: a query token starting with '--' is query text, not an unrecognized flag", async () => {
  await withMock(
    ({ pathname, searchParams }) => {
      assert.equal(pathname, "/api/v1/search");
      assert.equal(searchParams.get("q"), "--annual-report");
      assert.equal(searchParams.get("type"), "packs");
      return { status: 200, body: { results: [] } };
    },
    async () => {
      const code = await run(["search", "--annual-report", "--type", "packs", ...AUTH_ARGS]);
      assert.equal(code, 0);
    },
  );
});

// ASOS-60 review round 1 (correctness, medium): a recognized flag given with
// no following value (end of args) must be silently omitted, matching the
// pre-ASOS-60 behavior — not resolved to the shared parser's boolean
// fallback `true`, which would send the literal query-string value "true"
// to the server (verified against a mock server prior to this fix).
test("search: a trailing --limit with no value is omitted, never sent as the literal \"true\"", async () => {
  await withMock(
    ({ pathname, searchParams }) => {
      assert.equal(pathname, "/api/v1/search");
      assert.equal(searchParams.get("q"), "foo");
      assert.equal(searchParams.get("limit"), null, "an omitted --limit value must not be sent at all");
      assert.ok(!searchParams.has("limit") || searchParams.get("limit") !== "true");
      return { status: 200, body: { results: [] } };
    },
    async () => {
      const code = await run(["search", "foo", "--limit", ...AUTH_ARGS]);
      assert.equal(code, 0);
    },
  );
});

test("list: lists packs with an optional --limit", async () => {
  await withMock(
    ({ searchParams }) => {
      assert.equal(searchParams.get("limit"), "10");
      return { status: 200, body: { packs: [{ id: "pack_1", status: "ready", itemCount: 2, title: "Hi", createdAt: Date.now() }], total: 1 } };
    },
    async ({ logs }) => {
      const code = await run(["list", "--limit", "10", ...AUTH_ARGS]);
      assert.equal(code, 0);
      assert.ok(logs.join("\n").includes("Total: 1"));
    },
  );
});

test("credits: a key without the opt-in billing:read scope gets a clear hint (exit 1)", async () => {
  await withMock(
    () => ({
      status: 403,
      body: { error: 'this API key lacks the "billing:read" scope', code: "insufficient_scope", requiredScope: "billing:read" },
    }),
    async ({ errors }) => {
      const code = await run(["credits", ...AUTH_ARGS]);
      assert.equal(code, 1);
      const err = errors.join("\n");
      assert.ok(err.includes('"billing:read" scope'));
      assert.ok(err.includes("Studio > Developers"));
    },
  );
});

test("credits: shows the credit history with signed changes and the next cursor", async () => {
  await withMock(
    ({ method, pathname, searchParams }) => {
      assert.equal(method, "GET");
      assert.equal(pathname, "/api/v1/credits/history");
      assert.equal(searchParams.get("limit"), "2");
      assert.equal(searchParams.get("cursor"), "j9");
      return {
        status: 200,
        body: {
          source: "ledger",
          entries: [
            { id: "j8", createdAt: Date.UTC(2031, 2, 11), label: "Held for a post to LinkedIn: 1 credit", kind: "hold", feature: "publish.post", amount: 1, change: -1, postId: "i1", channel: "LinkedIn", legacy: false },
            { id: "l3", createdAt: Date.UTC(2031, 2, 10), label: "Top-up: 750 credits", kind: "topup", feature: null, amount: 750, change: 750, postId: null, channel: null, legacy: true },
          ],
          nextCursor: "l3",
        },
      };
    },
    async ({ logs }) => {
      const code = await run(["credits", "--limit", "2", "--cursor", "j9", ...AUTH_ARGS]);
      assert.equal(code, 0);
      const out = logs.join("\n");
      assert.ok(out.includes("Held for a post to LinkedIn: 1 credit"));
      assert.ok(out.includes("+750"));
      assert.ok(out.includes("-1"));
      assert.ok(out.includes("More: sdm credits --cursor l3"));
    },
  );
});

test("ASOS-978: draft refused by the safety screen prints the server's exact message with its code, and exits 1", async () => {
  const paused = "AI generation is paused on your account after repeated safety blocks, until our team reviews it. Nothing was charged. See our Acceptable Use Policy.";
  await withMock(
    () => ({ status: 403, body: { error: paused, code: "SAFETY_PAUSED", acceptable_use_url: "https://socialdigitalmarketer.com/legal/acceptable-use" } }),
    async ({ errors }) => {
      const code = await run(["draft", "Three habits for a calm morning", "--type", "text", ...AUTH_ARGS]);
      assert.equal(code, 1);
      const err = errors.join("\n");
      assert.ok(err.startsWith(`API error 403 (SAFETY_PAUSED): ${paused}`), err);
      assert.ok(err.includes("Acceptable Use Policy: https://socialdigitalmarketer.com/legal/acceptable-use"), err);
    },
  );
});

test("an API error surfaces the server's message and exits 1", async () => {
  await withMock(
    () => ({ status: 404, body: { error: "item not found" } }),
    async ({ errors }) => {
      const code = await run(["metrics", "item_missing", ...AUTH_ARGS]);
      assert.equal(code, 1);
      assert.ok(errors.join("\n").includes("item not found"));
    },
  );
});
