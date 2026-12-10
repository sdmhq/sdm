import { test } from "node:test";
import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import { confirmLocally } from "../src/lib/confirm.js";

function ttyInput(answer) {
  const input = new PassThrough();
  input.isTTY = true;
  setImmediate(() => input.end(answer));
  return input;
}

function collect() {
  const out = new PassThrough();
  const chunks = [];
  out.on("data", (c) => chunks.push(String(c)));
  return { out, text: () => chunks.join("") };
}

test("confirmLocally: on a TTY, writes the prompt to the given output stream and accepts y", async () => {
  const stderr = collect();
  const ok = await confirmLocally({}, "Approve exactly this content? [y/N]: ", { input: ttyInput("y\n"), output: stderr.out });
  assert.equal(ok, true);
  assert.ok(stderr.text().includes("Approve exactly this content?"), "the prompt must be visible on the stream it was given (stderr in --json mode)");
});

test("confirmLocally: on a TTY, anything but y/yes declines", async () => {
  const out = collect();
  assert.equal(await confirmLocally({}, "Proceed? [y/N]: ", { input: ttyInput("n\n"), output: out.out }), false);
});

test("confirmLocally: --yes/--confirm skip the prompt entirely", async () => {
  const out = collect();
  assert.equal(await confirmLocally({ yes: true }, "Proceed? [y/N]: ", { input: ttyInput(""), output: out.out }), true);
  assert.equal(out.text(), "");
});

test("confirmLocally: a non-TTY input without --yes/--confirm refuses", async () => {
  const input = new PassThrough();
  input.isTTY = false;
  await assert.rejects(() => confirmLocally({}, "Proceed? [y/N]: ", { input }), /non-interactive session/);
});
