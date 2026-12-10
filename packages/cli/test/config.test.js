import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, statSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  loadConfig,
  saveConfig,
  resolveAuth,
  maskKey,
  apiKeyFromEnv,
  urlFromEnv,
  configPath,
  legacyConfigPath,
} from "../src/lib/config.js";

function tmpConfigEnv() {
  const dir = mkdtempSync(join(tmpdir(), "sdm-cli-test-"));
  const path = join(dir, ".sdm.json");
  // Also isolate the legacy path (ASOS-88): loadConfig() falls back to
  // SMDM_CONFIG_PATH (default ~/.smdm.json) when the new path's file doesn't
  // exist, so leaving it unset here would let a real legacy config file on
  // the machine running the suite leak into these "isolated" tests.
  return { env: { SDM_CONFIG_PATH: path, SMDM_CONFIG_PATH: join(dir, ".smdm.json") }, dir };
}

/** Runs `fn` with console.error replaced by a capturing stub, and restores it
 * afterward even if `fn` throws. Used to assert on the ASOS-88 deprecation/
 * migration notices, which are console.error (stderr), not console.log. */
function withCapturedErrors(fn) {
  const lines = [];
  const original = console.error;
  console.error = (...args) => lines.push(args.map(String).join(" "));
  try {
    return fn(lines);
  } finally {
    console.error = original;
  }
}

test("saveConfig + loadConfig round-trip", () => {
  const { env, dir } = tmpConfigEnv();
  try {
    assert.deepEqual(loadConfig(env), {});
    saveConfig({ apiKey: "sdm_live_abc123", url: "https://example.test" }, env);
    assert.deepEqual(loadConfig(env), { apiKey: "sdm_live_abc123", url: "https://example.test" });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("saveConfig writes the config file with mode 0600 (secret-bearing file, not world/group readable)", { skip: process.platform === "win32" }, () => {
  const { env, dir } = tmpConfigEnv();
  try {
    saveConfig({ apiKey: "sdm_live_abc123", url: "https://example.test" }, env);
    const mode = statSync(env.SDM_CONFIG_PATH).mode & 0o777;
    assert.equal(mode, 0o600, `expected mode 0600, got ${mode.toString(8)}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("loadConfig returns {} for a missing file", () => {
  const { env, dir } = tmpConfigEnv();
  try {
    assert.deepEqual(loadConfig(env), {});
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("loadConfig returns {} for a corrupt (invalid JSON) file, instead of throwing", () => {
  // This is mutation-tested: if the try/catch in loadConfig were removed,
  // JSON.parse would throw and this test would fail with an uncaught
  // SyntaxError instead of the assertion below passing.
  const { env, dir } = tmpConfigEnv();
  try {
    writeFileSync(env.SDM_CONFIG_PATH, "{ not valid json", "utf8");
    assert.deepEqual(loadConfig(env), {});
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("resolveAuth priority: flag > env > config file > default", () => {
  const { env, dir } = tmpConfigEnv();
  try {
    saveConfig({ apiKey: "sdm_live_fromconfig000", url: "https://from-config.test" }, env);

    // config file only
    let auth = resolveAuth({}, env);
    assert.equal(auth.apiKey, "sdm_live_fromconfig000");
    assert.equal(auth.baseUrl, "https://from-config.test");
    assert.equal(auth.source, "config");

    // env beats config file
    auth = resolveAuth({}, { ...env, SDM_API_KEY: "sdm_live_fromenv0000000" });
    assert.equal(auth.apiKey, "sdm_live_fromenv0000000");
    assert.equal(auth.source, "env");

    // flag beats env and config file
    auth = resolveAuth({ apiKey: "sdm_live_fromflag000000" }, { ...env, SDM_API_KEY: "sdm_live_fromenv0000000" });
    assert.equal(auth.apiKey, "sdm_live_fromflag000000");
    assert.equal(auth.source, "flag");

    // no key anywhere
    auth = resolveAuth({}, { SDM_CONFIG_PATH: join(dir, "nope.json"), SMDM_CONFIG_PATH: join(dir, "nope-legacy.json") });
    assert.equal(auth.apiKey, "");
    assert.equal(auth.source, "none");
    assert.equal(auth.baseUrl, "https://app.socialdigitalmarketer.com");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("resolveAuth strips a trailing slash from the base URL", () => {
  const { env, dir } = tmpConfigEnv();
  try {
    const auth = resolveAuth({ url: "https://example.test/" }, env);
    assert.equal(auth.baseUrl, "https://example.test");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("maskKey never returns the full key", () => {
  const key = "sdm_live_0123456789abcdef0123456789abcdef01234567";
  const masked = maskKey(key);
  assert.notEqual(masked, key);
  assert.ok(!masked.includes(key.slice(20)), "masked key must not contain the key's tail");
  assert.equal(masked, "sdm_live_012…");
});

test("maskKey handles missing/short keys without throwing", () => {
  assert.equal(maskKey(""), "(none)");
  assert.equal(maskKey(undefined), "(none)");
  assert.equal(maskKey("short"), "*****");
});

// -----------------------------------------------------------------------
// ASOS-88 (smdm -> sdm rename) compatibility: legacy SMDM_* env vars and
// ~/.smdm.json must keep working for existing tester setups.
// -----------------------------------------------------------------------

test("apiKeyFromEnv/urlFromEnv: legacy SMDM_* env vars work when SDM_* is unset, with a deprecation notice", () => {
  withCapturedErrors((lines) => {
    assert.equal(apiKeyFromEnv({ SMDM_API_KEY: "smdm_live_legacy" }), "smdm_live_legacy");
    assert.equal(urlFromEnv({ SMDM_API_URL: "https://legacy.example.test" }), "https://legacy.example.test");
    assert.equal(lines.length, 2, `expected exactly 2 deprecation notices, got: ${JSON.stringify(lines)}`);
    assert.match(lines[0], /SMDM_API_KEY is deprecated.*SDM_API_KEY/);
    assert.match(lines[1], /SMDM_API_URL is deprecated.*SDM_API_URL/);
  });
});

test("apiKeyFromEnv/urlFromEnv: SDM_* wins when both SDM_* and legacy SMDM_* are set, with no notice", () => {
  withCapturedErrors((lines) => {
    assert.equal(apiKeyFromEnv({ SDM_API_KEY: "sdm_live_new", SMDM_API_KEY: "smdm_live_old" }), "sdm_live_new");
    assert.equal(
      urlFromEnv({ SDM_API_URL: "https://new.example.test", SMDM_API_URL: "https://old.example.test" }),
      "https://new.example.test",
    );
    assert.deepEqual(lines, [], "SDM_* taking priority must not print a legacy-fallback notice");
  });
});

test("apiKeyFromEnv/urlFromEnv: undefined when neither SDM_* nor legacy SMDM_* is set", () => {
  assert.equal(apiKeyFromEnv({}), undefined);
  assert.equal(urlFromEnv({}), undefined);
});

test("resolveAuth: a legacy SMDM_API_KEY/SMDM_API_URL authenticates exactly like SDM_API_KEY/SDM_API_URL", () => {
  const { env, dir } = tmpConfigEnv();
  try {
    withCapturedErrors((lines) => {
      const auth = resolveAuth({}, { ...env, SMDM_API_KEY: "smdm_live_legacy", SMDM_API_URL: "https://legacy.example.test" });
      assert.equal(auth.apiKey, "smdm_live_legacy");
      assert.equal(auth.baseUrl, "https://legacy.example.test");
      assert.equal(auth.source, "env");
      assert.ok(lines.some((l) => l.includes("SMDM_API_KEY")), "expected a legacy SMDM_API_KEY notice");
      assert.ok(lines.some((l) => l.includes("SMDM_API_URL")), "expected a legacy SMDM_API_URL notice");
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("legacy CLI config: ~/.smdm.json is picked up when ~/.sdm.json doesn't exist yet, and migrated on the next save", () => {
  const dir = mkdtempSync(join(tmpdir(), "sdm-cli-test-"));
  try {
    const newPath = join(dir, ".sdm.json");
    const oldPath = join(dir, ".smdm.json");
    const env = { SDM_CONFIG_PATH: newPath, SMDM_CONFIG_PATH: oldPath };

    // configPath()/legacyConfigPath() resolve independently to the two
    // overrides above, mirroring how they resolve to ~/.sdm.json / ~/.smdm.json
    // by default (no override) outside tests.
    assert.equal(configPath(env), newPath);
    assert.equal(legacyConfigPath(env), oldPath);

    writeFileSync(oldPath, JSON.stringify({ apiKey: "smdm_live_legacy", url: "https://legacy.example.test" }), "utf8");
    assert.equal(existsSync(newPath), false, "the new config file must not exist yet for this test to be meaningful");

    // 1. loadConfig() reads the legacy file (with a note), and does NOT delete it.
    withCapturedErrors((lines) => {
      const loaded = loadConfig(env);
      assert.deepEqual(loaded, { apiKey: "smdm_live_legacy", url: "https://legacy.example.test" });
      assert.ok(
        lines.some((l) => l.includes(oldPath) && l.includes(newPath)),
        `expected a migration note naming both paths, got: ${JSON.stringify(lines)}`,
      );
    });
    assert.ok(existsSync(oldPath), "the legacy file must be left in place, never silently deleted");
    assert.equal(existsSync(newPath), false, "loadConfig() alone must not write the new file — only a save does");

    // 2. resolveAuth() surfaces the migrated-from-legacy-file value with source "config".
    const auth = withCapturedErrors(() => resolveAuth({}, env));
    assert.equal(auth.apiKey, "smdm_live_legacy");
    assert.equal(auth.source, "config");

    // 3. The next save() (e.g. `sdm login`) migrates: writes the NEW path...
    const savedPath = saveConfig({ apiKey: "sdm_live_new", url: "https://new.example.test" }, env);
    assert.equal(savedPath, newPath);
    assert.deepEqual(JSON.parse(readFileSync(newPath, "utf8")), { apiKey: "sdm_live_new", url: "https://new.example.test" });
    // ...and the legacy file is still left untouched (old content, not deleted).
    assert.deepEqual(JSON.parse(readFileSync(oldPath, "utf8")), { apiKey: "smdm_live_legacy", url: "https://legacy.example.test" });

    // 4. Once the new file exists, it wins over the legacy one — no more fallback.
    withCapturedErrors((lines) => {
      assert.deepEqual(loadConfig(env), { apiKey: "sdm_live_new", url: "https://new.example.test" });
      assert.deepEqual(lines, [], "reading the new file must not print a legacy-fallback note");
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("legacy CLI config: with neither file present, loadConfig returns {} and prints no note", () => {
  const dir = mkdtempSync(join(tmpdir(), "sdm-cli-test-"));
  try {
    const env = { SDM_CONFIG_PATH: join(dir, ".sdm.json"), SMDM_CONFIG_PATH: join(dir, ".smdm.json") };
    withCapturedErrors((lines) => {
      assert.deepEqual(loadConfig(env), {});
      assert.deepEqual(lines, []);
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("configPath: falls back to legacy SMDM_CONFIG_PATH (as the primary path, not just a read fallback) when SDM_CONFIG_PATH is unset, with a one-line deprecation notice; loadConfig/saveConfig use that same path (review round 1)", () => {
  const dir = mkdtempSync(join(tmpdir(), "sdm-cli-test-"));
  try {
    const legacyOnlyPath = join(dir, "legacy-only.json");
    const env = { SMDM_CONFIG_PATH: legacyOnlyPath };

    withCapturedErrors((lines) => {
      assert.equal(
        configPath(env),
        legacyOnlyPath,
        "configPath() must resolve to SMDM_CONFIG_PATH's value when SDM_CONFIG_PATH is unset, not silently ignore it",
      );
      assert.equal(lines.length, 1, `expected exactly 1 deprecation notice, got: ${JSON.stringify(lines)}`);
      assert.match(lines[0], /SMDM_CONFIG_PATH is deprecated.*SDM_CONFIG_PATH/);
    });

    // saveConfig() must write to that same resolved path, not silently to ~/.sdm.json.
    const savedPath = saveConfig({ apiKey: "sdm_live_only_legacy_env", url: "https://example.test" }, env);
    assert.equal(savedPath, legacyOnlyPath);
    assert.deepEqual(JSON.parse(readFileSync(legacyOnlyPath, "utf8")), {
      apiKey: "sdm_live_only_legacy_env",
      url: "https://example.test",
    });

    // loadConfig() reads it back from that same path too.
    assert.deepEqual(loadConfig(env), { apiKey: "sdm_live_only_legacy_env", url: "https://example.test" });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("envWithLegacyFallback (e.g. via configPath): resolving the same env object twice prints the deprecation notice only once, not once per call (review round 1 — this was `sdm login` printing every legacy-env notice twice)", () => {
  const dir = mkdtempSync(join(tmpdir(), "sdm-cli-test-"));
  try {
    const env = { SMDM_CONFIG_PATH: join(dir, "x.json") };
    withCapturedErrors((lines) => {
      configPath(env);
      configPath(env);
      assert.equal(lines.length, 1, `expected exactly 1 notice across 2 calls with the same env object, got: ${JSON.stringify(lines)}`);
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("resolveAuth/legacyConfigPath: an explicit SDM_CONFIG_PATH alone (no SMDM_CONFIG_PATH) must not fall back to a real ~/.smdm.json in the home directory (review round 1)", () => {
  const homeDir = mkdtempSync(join(tmpdir(), "sdm-cli-test-home-"));
  const originalHome = process.env.HOME;
  const originalUserProfile = process.env.USERPROFILE;
  try {
    writeFileSync(
      join(homeDir, ".smdm.json"),
      JSON.stringify({ apiKey: "smdm_live_real_home_leak", url: "https://real-home.example.test" }),
      "utf8",
    );
    process.env.HOME = homeDir;
    if (process.platform === "win32") process.env.USERPROFILE = homeDir;

    const isolatedButNonexistent = join(homeDir, "does-not-exist", ".sdm.json");
    const env = { SDM_CONFIG_PATH: isolatedButNonexistent };

    assert.equal(
      legacyConfigPath(env),
      undefined,
      "an explicit SDM_CONFIG_PATH alone must resolve to no legacy path, not the default ~/.smdm.json",
    );

    withCapturedErrors((lines) => {
      const auth = resolveAuth({}, env);
      assert.equal(auth.source, "none", "must not silently pick up the real home directory's legacy config");
      assert.equal(auth.apiKey, "");
      assert.deepEqual(lines, [], "must not read or warn about a legacy home-dir file when SDM_CONFIG_PATH was set explicitly");
    });
  } finally {
    process.env.HOME = originalHome;
    if (process.platform === "win32") process.env.USERPROFILE = originalUserProfile;
    rmSync(homeDir, { recursive: true, force: true });
  }
});

test("key-format checks: both a new sdm_live_ and a legacy smdm_live_ key pass through resolveAuth/maskKey unchanged", () => {
  const { env, dir } = tmpConfigEnv();
  try {
    for (const key of ["sdm_live_0123456789abcdef0123456789abcdef01234567", "smdm_live_0123456789abcdef0123456789abcdef01234567"]) {
      const auth = resolveAuth({ apiKey: key }, env);
      assert.equal(auth.apiKey, key, `${key} must not be rejected or altered by resolveAuth`);
      assert.ok(maskKey(key).startsWith(key.slice(0, 12)), `${key} must mask to its own prefix, not be rejected`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
