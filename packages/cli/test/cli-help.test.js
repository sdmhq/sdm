import { test } from "node:test";
import assert from "node:assert/strict";
import { run } from "../src/cli.js";
import { commands } from "../src/commands/index.js";
import { captureConsole } from "../test-support/capture-console.js";

const CORE_LOOP = ["login", "brand", "draft", "schedule", "publish", "status", "insights"];

test("the core loop (authenticate, brand, draft, schedule, publish, status, insights) is covered", () => {
  const names = commands.map((c) => c.name);
  for (const step of CORE_LOOP) {
    assert.ok(names.includes(step), `missing core-loop command: ${step}`);
  }
});

test("every registered command exits 0 and prints its help for --help", async () => {
  for (const cmd of commands) {
    const cap = captureConsole();
    let code;
    try {
      code = await run([cmd.name, "--help"]);
    } finally {
      cap.restore();
    }
    assert.equal(code, 0, `sdm ${cmd.name} --help should exit 0`);
    const printed = cap.logs.join("\n");
    assert.ok(printed.includes("Usage:"), `sdm ${cmd.name} --help should print a Usage: line`);
    assert.ok(printed.includes(cmd.name), `sdm ${cmd.name} --help output should mention the command name`);
  }
});

test("-h is equivalent to --help for a command", async () => {
  const cap = captureConsole();
  let code;
  try {
    code = await run(["draft", "-h"]);
  } finally {
    cap.restore();
  }
  assert.equal(code, 0);
  assert.ok(cap.logs.join("\n").includes("Usage: sdm draft"));
});

test("sdm --help and sdm (no args) print the same top-level help and exit 0", async () => {
  const capA = captureConsole();
  const codeA = await run([]);
  capA.restore();

  const capB = captureConsole();
  const codeB = await run(["--help"]);
  capB.restore();

  assert.equal(codeA, 0);
  assert.equal(codeB, 0);
  assert.equal(capA.logs.join("\n"), capB.logs.join("\n"));
  assert.ok(capA.logs.join("\n").includes("Core loop:"));
});

test("unknown command exits 2 with a usage message", async () => {
  const cap = captureConsole();
  let code;
  try {
    code = await run(["frobnicate"]);
  } finally {
    cap.restore();
  }
  assert.equal(code, 2);
  assert.ok(cap.errors.join("\n").includes("Unknown command"));
});

test("aliases (create, voices, get) resolve to their canonical command's help", async () => {
  const cases = [
    ["create", "sdm draft"],
    ["voices", "sdm brand"],
    ["get", "sdm status"],
  ];
  for (const [alias, expectedUsagePrefix] of cases) {
    const cap = captureConsole();
    let code;
    try {
      code = await run([alias, "--help"]);
    } finally {
      cap.restore();
    }
    assert.equal(code, 0);
    assert.ok(cap.logs.join("\n").includes(expectedUsagePrefix), `alias ${alias} should show ${expectedUsagePrefix} help`);
  }
});

test("approve is a real, distinct command (ASOS-57) — not an alias of publish", () => {
  const approveCmd = commands.find((c) => c.name === "approve");
  const publishCmd = commands.find((c) => c.name === "publish");
  assert.ok(approveCmd, "approve should be a registered command");
  assert.ok(publishCmd);
  assert.notEqual(approveCmd, publishCmd);
  assert.match(approveCmd.usage, /^sdm approve /);
  assert.match(approveCmd.help, /POST \/api\/v1\/items\/:id\/approve/);
});

test("the review-workflow commands (submit, approve, reject, pending, history) are registered", () => {
  const names = commands.map((c) => c.name);
  for (const name of ["submit", "approve", "reject", "pending", "history"]) {
    assert.ok(names.includes(name), `missing review-workflow command: ${name}`);
  }
});

test("--api-key / --url refuse to swallow a following flag as their value", async () => {
  const { run } = await import("../src/cli.js");
  const errs = [];
  const orig = console.error;
  console.error = (m) => errs.push(String(m));
  try {
    const code = await run(["login", "--api-key", "--insecure"]);
    assert.notEqual(code, 0);
    assert.ok(errs.some((e) => /--api-key requires a value/.test(e)));
  } finally {
    console.error = orig;
  }
});
