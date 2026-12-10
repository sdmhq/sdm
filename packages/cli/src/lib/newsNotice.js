import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { configPath } from "./config.js";
import { apiRequest } from "./http.js";

/**
 * ASOS-990.1: after a command, one line on stderr when the person has SDM news they haven't seen, at most once a day.
 *
 * Never in the way: off with SDM_NO_NEWS=1, with --json, when stdout is not a terminal (scripts, CI, agents), after
 * `sdm whats-new`, `sdm login` and help, and when there is no API key. The check is one GET with a short timeout; every
 * error is swallowed. The time of the last check is kept in `.sdm-news-check.json` next to the config file, and when that
 * file cannot be written the check is skipped rather than repeated on every command.
 */
export const NEWS_CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;
export const NEWS_CHECK_TIMEOUT_MS = 1500;
const SKIP_COMMANDS = new Set(["whats-new", "login"]);

export function newsCheckPath(env = process.env) {
  return join(dirname(configPath(env)), ".sdm-news-check.json");
}

/** Whether to check at all. `isTTY` is stdout's. */
export function newsNoticeWanted({ env = process.env, jsonMode, command, isTTY, auth }) {
  if (env.SDM_NO_NEWS === "1" || env.SDM_NO_NEWS === "true") return false;
  if (jsonMode || !isTTY || !auth?.apiKey) return false;
  return !SKIP_COMMANDS.has(command);
}

/** Records this check now; false when the file can't be written (then no check is made). */
function claimDailyCheck(env, now) {
  const file = newsCheckPath(env);
  try {
    const last = Number(JSON.parse(readFileSync(file, "utf8"))?.checkedAt);
    if (Number.isFinite(last) && now - last < NEWS_CHECK_INTERVAL_MS && last <= now) return false;
  } catch {
    // no file yet, or unreadable: check now
  }
  try {
    writeFileSync(file, JSON.stringify({ checkedAt: now }) + "\n", { mode: 0o600 });
    return true;
  } catch {
    return false;
  }
}

/** The line to print, or null. Never throws. */
export async function newsNoticeLine({ env = process.env, auth, now = Date.now(), request = apiRequest }) {
  try {
    if (!claimDailyCheck(env, now)) return null;
    const page = await request("GET", "/api/v1/news", {
      query: { unseen: "true", limit: 1 },
      auth,
      signal: AbortSignal.timeout(NEWS_CHECK_TIMEOUT_MS),
    });
    const n = Number(page?.unseenCount);
    if (!Number.isInteger(n) || n < 1) return null;
    return `SDM has ${n === 1 ? "1 new update" : `${n} new updates`} for you: run "sdm whats-new" to read ${n === 1 ? "it" : "them"} (SDM_NO_NEWS=1 hides this line).`;
  } catch {
    return null;
  }
}
