#!/usr/bin/env node
/**
 * @sdmhq/cli (command `sdm`) — zero-dependency CLI for the SDM (Social Digital Marketer) API.
 * Requires Node 18+ (global fetch). This file is only the bin entry point;
 * all logic lives in ./cli.js and ./commands/** so it can be unit tested
 * without spawning a process.
 */

import { run } from "./cli.js";

run(process.argv.slice(2))
  .then((code) => {
    process.exitCode = code;
  })
  .catch((err) => {
    console.error(`Unexpected error: ${err?.stack ?? err}`);
    process.exitCode = 1;
  });
