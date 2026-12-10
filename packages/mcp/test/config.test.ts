import test from "node:test";
import assert from "node:assert/strict";

import { loadConfig } from "../src/config.ts";

test("loadConfig throws a clear error when SDM_API_KEY is missing", () => {
  assert.throws(
    () => loadConfig({}),
    (err: unknown) => {
      assert.ok(err instanceof Error);
      assert.match(err.message, /SDM_API_KEY is required/);
      return true;
    },
  );
});

test("loadConfig throws when SDM_API_KEY is blank", () => {
  assert.throws(() => loadConfig({ SDM_API_KEY: "   " }), /SDM_API_KEY is required/);
});

test("loadConfig defaults SDM_API_URL to the hosted app", () => {
  const config = loadConfig({ SDM_API_KEY: "sdm_live_test" });
  assert.equal(config.apiKey, "sdm_live_test");
  assert.equal(config.baseUrl, "https://app.socialdigitalmarketer.com");
});

test("loadConfig strips a trailing slash from SDM_API_URL", () => {
  const config = loadConfig({
    SDM_API_KEY: "sdm_live_test",
    SDM_API_URL: "http://localhost:3400/",
  });
  assert.equal(config.baseUrl, "http://localhost:3400");
});

test("loadConfig accepts http:// for localhost", () => {
  const config = loadConfig({
    SDM_API_KEY: "sdm_live_test",
    SDM_API_URL: "http://localhost:3400",
  });
  assert.equal(config.baseUrl, "http://localhost:3400");
});

test("loadConfig refuses http:// for a non-local host (would leak the API key)", () => {
  assert.throws(
    () =>
      loadConfig({
        SDM_API_KEY: "sdm_live_test",
        SDM_API_URL: "http://example.com",
      }),
    /refusing to send the API key over plaintext/,
  );
});

test("loadConfig accepts https:// for a non-local host", () => {
  const config = loadConfig({
    SDM_API_KEY: "sdm_live_test",
    SDM_API_URL: "https://example.com",
  });
  assert.equal(config.baseUrl, "https://example.com");
});

test("loadConfig rejects a malformed SDM_API_URL", () => {
  assert.throws(
    () =>
      loadConfig({
        SDM_API_KEY: "sdm_live_test",
        SDM_API_URL: "not a url",
      }),
    /not a valid URL/,
  );
});

// -----------------------------------------------------------------------
// ASOS-88 (smdm -> sdm rename) compatibility: legacy SMDM_* env vars, and a
// legacy smdm_live_ key value, must keep working for existing MCP clients.
// -----------------------------------------------------------------------

/** Runs `fn` with console.error replaced by a capturing stub, restored even
 * if `fn` throws. Asserts on the ASOS-88 deprecation notices (stderr). */
function withCapturedErrors<T>(fn: (lines: string[]) => T): T {
  const lines: string[] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => {
    lines.push(args.map(String).join(" "));
  };
  try {
    return fn(lines);
  } finally {
    console.error = original;
  }
}

test("loadConfig: a legacy SMDM_API_KEY/SMDM_API_URL still authenticates, with a deprecation notice", () => {
  withCapturedErrors((lines) => {
    const config = loadConfig({ SMDM_API_KEY: "smdm_live_legacy", SMDM_API_URL: "https://legacy.example.test" });
    assert.equal(config.apiKey, "smdm_live_legacy");
    assert.equal(config.baseUrl, "https://legacy.example.test");
    assert.equal(lines.length, 2, `expected exactly 2 deprecation notices, got: ${JSON.stringify(lines)}`);
    assert.match(lines[0], /SMDM_API_KEY is deprecated.*SDM_API_KEY/);
    assert.match(lines[1], /SMDM_API_URL is deprecated.*SDM_API_URL/);
  });
});

test("loadConfig: SDM_* wins when both SDM_* and legacy SMDM_* are set, with no notice", () => {
  withCapturedErrors((lines) => {
    const config = loadConfig({
      SDM_API_KEY: "sdm_live_new",
      SMDM_API_KEY: "smdm_live_old",
      SDM_API_URL: "https://new.example.test",
      SMDM_API_URL: "https://old.example.test",
    });
    assert.equal(config.apiKey, "sdm_live_new");
    assert.equal(config.baseUrl, "https://new.example.test");
    assert.deepEqual(lines, [], "SDM_* taking priority must not print a legacy-fallback notice");
  });
});

test("loadConfig: a legacy smdm_live_ key prefix is accepted (never validated/rejected here) alongside sdm_live_", () => {
  for (const apiKey of ["sdm_live_test", "smdm_live_test"]) {
    const config = loadConfig({ SDM_API_KEY: apiKey });
    assert.equal(config.apiKey, apiKey, `${apiKey} must not be rejected or altered by loadConfig`);
  }
});

// ASOS-629.1: optional approve-only key, used only by approve_item / reject_item.
test("loadConfig: SDM_APPROVE_API_KEY is optional and absent by default", () => {
  const config = loadConfig({ SDM_API_KEY: "sdm_live_main" });
  assert.equal(config.approveApiKey, undefined);
});

test("loadConfig: SDM_APPROVE_API_KEY is read and trimmed; a blank value counts as unset", () => {
  assert.equal(loadConfig({ SDM_API_KEY: "sdm_live_main", SDM_APPROVE_API_KEY: "  sdm_live_appr  " }).approveApiKey, "sdm_live_appr");
  assert.equal(loadConfig({ SDM_API_KEY: "sdm_live_main", SDM_APPROVE_API_KEY: "   " }).approveApiKey, undefined);
});

test("loadConfig: SDM_APPROVE_API_KEY equal to SDM_API_KEY is refused (approval needs a separate key)", () => {
  assert.throws(
    () => loadConfig({ SDM_API_KEY: "sdm_live_same", SDM_APPROVE_API_KEY: "sdm_live_same" }),
    /SDM_APPROVE_API_KEY must be a different key/,
  );
});

// RFC-0016 §11 / A.7: SDM_WORKSPACE_ID and SDM_DOWNLOAD_DIR.
test("loadConfig: SDM_WORKSPACE_ID is optional, trimmed, and a blank value counts as unset", () => {
  assert.equal(loadConfig({ SDM_API_KEY: "sdm_live_main" }).workspaceId, undefined);
  assert.equal(loadConfig({ SDM_API_KEY: "sdm_live_main", SDM_WORKSPACE_ID: "  ws_123  " }).workspaceId, "ws_123");
  assert.equal(loadConfig({ SDM_API_KEY: "sdm_live_main", SDM_WORKSPACE_ID: "   " }).workspaceId, undefined);
  assert.equal(
    loadConfig({ SDM_API_KEY: "sdm_live_main", SDM_APPROVE_API_KEY: "sdm_live_appr", SDM_WORKSPACE_ID: "ws_9" }).workspaceId,
    "ws_9",
    "kept when an approve key is also set",
  );
});

test("loadConfig: SDM_WORKSPACE_ID with a space or a line break is refused (it is sent as a header)", () => {
  for (const bad of ["ws 1", "ws_1\r\nX-Evil: 1", "x".repeat(129)]) {
    assert.throws(() => loadConfig({ SDM_API_KEY: "sdm_live_main", SDM_WORKSPACE_ID: bad }), /SDM_WORKSPACE_ID is not a workspace id/);
  }
});

test("loadConfig: SDM_DOWNLOAD_DIR defaults to ./sdm-downloads and is trimmed", () => {
  assert.equal(loadConfig({ SDM_API_KEY: "sdm_live_main" }).downloadDir, "./sdm-downloads");
  assert.equal(loadConfig({ SDM_API_KEY: "sdm_live_main", SDM_DOWNLOAD_DIR: " /tmp/sdm " }).downloadDir, "/tmp/sdm");
  assert.equal(loadConfig({ SDM_API_KEY: "sdm_live_main", SDM_DOWNLOAD_DIR: "  " }).downloadDir, "./sdm-downloads");
});

// ASOS-850 (RFC-0016 R3): no default upload folder, so nothing is read unless the person names one.
test("loadConfig: SDM_UPLOAD_DIR has no default, is trimmed, and refuses a NUL", () => {
  assert.equal(loadConfig({ SDM_API_KEY: "sdm_live_main" }).uploadDir, undefined);
  assert.equal(loadConfig({ SDM_API_KEY: "sdm_live_main", SDM_UPLOAD_DIR: "  " }).uploadDir, undefined);
  assert.equal(loadConfig({ SDM_API_KEY: "sdm_live_main", SDM_UPLOAD_DIR: " /home/me/to-upload " }).uploadDir, "/home/me/to-upload");
  assert.throws(() => loadConfig({ SDM_API_KEY: "sdm_live_main", SDM_UPLOAD_DIR: "/a\0b" }), /NUL/);
});
