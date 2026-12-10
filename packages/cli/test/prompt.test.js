import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { promptSecret } from "../src/lib/prompt.js";

/** Fake stdin: an EventEmitter with the subset of the stream API promptSecret uses. */
function fakeInput() {
  const emitter = new EventEmitter();
  emitter.isTTY = false; // avoid touching real raw-mode machinery in tests
  emitter.resume = () => {};
  emitter.pause = () => {};
  emitter.setEncoding = () => {};
  return emitter;
}

function fakeOutput() {
  const chunks = [];
  return {
    chunks,
    write(s) {
      chunks.push(s);
    },
  };
}

test("promptSecret never writes typed characters to output (AC2: no plaintext echo)", async () => {
  const input = fakeInput();
  const output = fakeOutput();

  const pending = promptSecret("API key: ", { input, output });
  for (const ch of "sdm_live_super-secret-value") {
    input.emit("data", ch);
  }
  input.emit("data", "\n");

  const result = await pending;
  assert.equal(result, "sdm_live_super-secret-value");

  const written = output.chunks.join("");
  assert.equal(written, "API key: \n", "output must contain only the prompt and a trailing newline");
  assert.ok(!written.includes("sdm_live_super-secret-value"), "the secret must never appear in written output");
});

test("promptSecret supports backspace edits without echoing", async () => {
  const input = fakeInput();
  const output = fakeOutput();

  const pending = promptSecret("API key: ", { input, output });
  for (const ch of "wrongX") input.emit("data", ch);
  input.emit("data", "\u007f"); // backspace, drop the trailing X
  for (const ch of "-fixed") input.emit("data", ch);
  input.emit("data", "\r");

  const result = await pending;
  assert.equal(result, "wrong-fixed");
  assert.equal(output.chunks.join(""), "API key: \n");
});
