import { test } from "node:test";
import assert from "node:assert/strict";
import { parseFlags } from "../src/lib/flags.js";
import { UsageError } from "../src/lib/http.js";

test("parseFlags separates positionals from --flag value / boolean flags", () => {
  const result = parseFlags(["item_1", "--connection", "conn_2", "--wait", "--title", "Hello world"]);
  assert.deepEqual(result._, ["item_1"]);
  assert.equal(result.connection, "conn_2");
  assert.equal(result.wait, true);
  assert.equal(result.title, "Hello world");
});

test("parseFlags treats a flag immediately followed by another flag as boolean", () => {
  const result = parseFlags(["--wait", "--json"]);
  assert.equal(result.wait, true);
  assert.equal(result.json, true);
});

test("parseFlags keeps a lone dash as a positional (stdin marker)", () => {
  const result = parseFlags(["-", "--type", "text"]);
  assert.deepEqual(result._, ["-"]);
  assert.equal(result.type, "text");
});

// ---------------------------------------------------------------------------
// ASOS-60 / R-045: unknown-flag rejection (declared per call, opt-in) and
// repeatable flags (e.g. `--variant`).
// ---------------------------------------------------------------------------

test("parseFlags without `allowed` keeps today's permissive behavior (no validation)", () => {
  const result = parseFlags(["--whatever", "value"]);
  assert.equal(result.whatever, "value");
});

test("parseFlags with `allowed` accepts every declared flag", () => {
  const result = parseFlags(["item_1", "--connection", "conn_1", "--yes"], {
    allowed: ["connection", "yes"],
  });
  assert.deepEqual(result._, ["item_1"]);
  assert.equal(result.connection, "conn_1");
  assert.equal(result.yes, true);
});

test("parseFlags with `allowed` throws a UsageError naming an undeclared flag", () => {
  assert.throws(
    () => parseFlags(["item_1", "--forcee"], { allowed: ["connection", "yes"] }),
    (err) => {
      assert.ok(err instanceof UsageError);
      assert.equal(err.code, 2);
      assert.match(err.message, /--forcee/);
      return true;
    },
  );
});

test("parseFlags with `allowed`: an empty allowlist rejects every flag (positionals still pass through)", () => {
  const result = parseFlags(["item_1"], { allowed: [] });
  assert.deepEqual(result._, ["item_1"]);
  assert.throws(() => parseFlags(["item_1", "--json"], { allowed: [] }), UsageError);
});

test("parseFlags with `repeatable` collects every occurrence into an array, in order", () => {
  const result = parseFlags(
    ["base", "--variant", "linkedin=one", "--variant", "bluesky=two"],
    { allowed: ["variant"], repeatable: ["variant"] },
  );
  assert.deepEqual(result._, ["base"]);
  assert.deepEqual(result.variant, ["linkedin=one", "bluesky=two"]);
});

test("parseFlags with `repeatable`: a single occurrence still yields a one-element array", () => {
  const result = parseFlags(["--variant", "linkedin=one"], { repeatable: ["variant"] });
  assert.deepEqual(result.variant, ["linkedin=one"]);
});

test("parseFlags: a non-repeatable flag given twice keeps the old last-value-wins behavior", () => {
  const result = parseFlags(["--title", "first", "--title", "second"]);
  assert.equal(result.title, "second");
});

// ---------------------------------------------------------------------------
// ASOS-60 review round 1 (ux, medium): score.js's ad hoc arg scan let
// `--check` appear before or after its <itemId> positional. Migrating it to
// parseFlags(allowed: ["check"]) broke the before-the-positional order,
// because the default rule for a recognized flag consumes the very next
// non-"--" token as that flag's *value* — so `--check item_1` resolved to
// `{ check: "item_1" }`, losing the positional. `boolean` opts a flag out of
// ever consuming a value, fixing this at the shared-parser level.
// ---------------------------------------------------------------------------

test("parseFlags with `boolean`: a boolean flag never consumes the next token, even a positional right after it", () => {
  const result = parseFlags(["--check", "item_1"], { allowed: ["check"], boolean: ["check"] });
  assert.equal(result.check, true);
  assert.deepEqual(result._, ["item_1"]);
});

test("parseFlags with `boolean`: still resolves to true when given after the positional (existing order)", () => {
  const result = parseFlags(["item_1", "--check"], { allowed: ["check"], boolean: ["check"] });
  assert.equal(result.check, true);
  assert.deepEqual(result._, ["item_1"]);
});

test("parseFlags with `boolean`: a non-boolean flag is unaffected and still consumes its value", () => {
  const result = parseFlags(["--check", "--title", "Hello"], { allowed: ["check", "title"], boolean: ["check"] });
  assert.equal(result.check, true);
  assert.equal(result.title, "Hello");
});

// ---------------------------------------------------------------------------
// ASOS-60 review round 1 (security, medium): the unknown-flag error must
// never echo a flag's value — the common `--flag=value` spelling this
// parser doesn't support otherwise falls through the allowlist check with
// the *entire* token (including the value) as `key`, so a secret passed as
// `--api-key=<key>` used to be printed to stderr in full.
// ---------------------------------------------------------------------------

test("parseFlags with `allowed`: an unknown --flag=value token names only the flag, never the value, in the error", () => {
  assert.throws(
    () => parseFlags(["--api-key=sk_live_SECRETVALUE123"], { allowed: ["variant"] }),
    (err) => {
      assert.ok(err instanceof UsageError);
      assert.equal(err.code, 2);
      assert.match(err.message, /--api-key\b/);
      assert.ok(!err.message.includes("sk_live_SECRETVALUE123"), "the secret value must not appear in the error");
      assert.ok(!err.message.includes("SECRETVALUE123"), "no fragment of the secret may leak either");
      return true;
    },
  );
});

test("parseFlags with `allowed`: an unknown --flag=value token hints that --flag=value isn't supported", () => {
  assert.throws(
    () => parseFlags(["--url=https://user:pass@host"], { allowed: [] }),
    (err) => {
      assert.ok(err instanceof UsageError);
      assert.match(err.message, /--url\b/);
      assert.ok(!err.message.includes("user:pass@host"), "credentials embedded in the value must not leak");
      assert.match(err.message, /--flag=value/);
      return true;
    },
  );
});

test("parseFlags with `allowed`: control/ANSI bytes in an unknown flag name are stripped from the error", () => {
  assert.throws(
    () => parseFlags(["--forc\u001b[31mee"], { allowed: [] }),
    (err) => {
      assert.ok(err instanceof UsageError);
      assert.ok(!err.message.includes("\u001b"), "raw ESC byte must not reach the terminal");
      return true;
    },
  );
});
