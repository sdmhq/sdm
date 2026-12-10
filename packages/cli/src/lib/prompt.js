/**
 * Interactive prompts for `sdm login`. Streams are injectable so tests can
 * exercise the no-echo guarantee without a real TTY.
 */

import { createInterface } from "node:readline";

export function prompt(question, { input = process.stdin, output = process.stdout } = {}) {
  return new Promise((resolve) => {
    const rl = createInterface({ input, output });
    rl.question(question, (ans) => {
      rl.close();
      resolve(ans.trim());
    });
  });
}

const BACKSPACE = "\u007f";
const CTRL_C = "\u0003";
const CTRL_D = "\u0004";

/**
 * Reads a line of input without ever writing the typed characters back to
 * `output` — only the prompt text and a trailing newline are written there.
 * This is the mechanism behind AC2 ("no plaintext secret echoed").
 */
export function promptSecret(question, { input = process.stdin, output = process.stdout } = {}) {
  return new Promise((resolve, reject) => {
    output.write(question);
    const isTTY = !!input.isTTY;
    if (isTTY) input.setRawMode?.(true);
    input.resume?.();
    input.setEncoding?.("utf8");

    let val = "";
    const onData = (ch) => {
      if (ch === "\n" || ch === "\r" || ch === CTRL_D) {
        cleanup();
        output.write("\n");
        resolve(val);
      } else if (ch === CTRL_C) {
        cleanup();
        output.write("\n");
        reject(new Error("cancelled"));
      } else if (ch === BACKSPACE || ch === "\b") {
        val = val.slice(0, -1);
      } else {
        val += ch;
      }
    };
    const cleanup = () => {
      if (isTTY) input.setRawMode?.(false);
      input.pause?.();
      input.removeListener("data", onData);
    };
    input.on("data", onData);
  });
}
