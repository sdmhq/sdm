/**
 * Shared pieces of `sdm studio` (RFC-0016): the brief flags, run output, the event-stream follower, downloads and the
 * AI Studio error hints. Paths and bodies follow RFC-0016 Appendix A.
 */

import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdir, open, rename, rm, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pipeline } from "node:stream/promises";
import { ApiError, UsageError } from "./http.js";
import { sanitizeText } from "./format.js";
import { encodeIdSegment } from "./ids.js";
import { parseSSE } from "./sse.js";
import { safetyErrorHint } from "./safety.js";

export const STUDIO = "/api/v1/ai-studio";
export const runPath = (runId) => `${STUDIO}/runs/${encodeIdSegment(runId)}`;
export const DEFAULT_TIER = "animatic"; // the host's default run tier (DEFAULT_RUN_TIER)
const FINISHED = new Set(["completed", "failed", "cancelled"]);

const t = sanitizeText;
/** A server value for one human-readable line: objects as compact JSON, control characters stripped. */
const show = (v) => t(v !== null && typeof v === "object" ? JSON.stringify(v) : v);
const isCredits = (v) => Number.isSafeInteger(v) && v >= 0;

/* ---------------------------------------------------------------- flags */

/** A flag that takes a value: undefined when absent, a usage error when given bare (`--tier` with no value). */
export function valueOf(flags, name) {
  const v = flags[name];
  if (v === undefined) return undefined;
  if (typeof v !== "string") throw new UsageError(`--${name} requires a value.`);
  return v;
}

/** A JSON object from a file (`--inputs-file`, `--payload-file`, `--body-file`). The content is never echoed. */
export function readJsonObject(path, flag) {
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch (err) {
    throw new UsageError(`${flag} ${path}: cannot read a JSON object (${err.code ?? "invalid JSON"}).`);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new UsageError(`${flag} ${path}: the file must hold a JSON object.`);
  }
  return Object.assign(Object.create(null), parsed);
}

/** `--input k=v`: v as JSON when it parses (numbers, true/false, arrays, objects), else as text. */
export function parseInputEntry(raw) {
  const eq = typeof raw === "string" ? raw.indexOf("=") : -1;
  if (eq <= 0) throw new UsageError(`--input needs key=value, e.g. --input idea="a launch teaser" (got ${JSON.stringify(t(raw === true ? "" : raw))}).`);
  const value = raw.slice(eq + 1);
  try {
    return [raw.slice(0, eq), JSON.parse(value)];
  } catch {
    return [raw.slice(0, eq), value];
  }
}

/** `--brand none|profile:<id>` as a run's or a plan's `brand` (undefined when the flag is absent). */
export function brandOf(brandFlag) {
  if (brandFlag === undefined) return undefined;
  if (brandFlag === "none") return { kind: "none" };
  if (typeof brandFlag === "string" && brandFlag.startsWith("profile:") && brandFlag.length > "profile:".length) return { kind: "profile", id: brandFlag.slice("profile:".length) };
  throw new UsageError(`--brand must be "none" or "profile:<id>" (got ${JSON.stringify(t(brandFlag))}).`);
}

/**
 * The brief of `estimate` and `run`: `--inputs-file f.json` and/or repeatable `--input k=v` (an `--input` wins over the
 * file), `--tier` (default animatic), repeatable `--target network:aspect`, `--brand none|profile:<id>`.
 */
export function briefOf(flags) {
  const file = valueOf(flags, "inputs-file");
  const inputs = file ? readJsonObject(file, "--inputs-file") : Object.create(null);
  for (const raw of flags.input ?? []) {
    const [k, v] = parseInputEntry(raw);
    inputs[k] = v;
  }
  const tier = valueOf(flags, "tier") ?? DEFAULT_TIER;
  const targets = (flags.target ?? []).map((raw) => {
    const colon = typeof raw === "string" ? raw.indexOf(":") : -1;
    if (colon <= 0 || colon === raw.length - 1) {
      throw new UsageError(`--target needs network:aspect, e.g. --target instagram:9:16 (got ${JSON.stringify(t(raw === true ? "" : raw))}).`);
    }
    return { network: raw.slice(0, colon), aspect_ratio: raw.slice(colon + 1) };
  });
  const brand = brandOf(valueOf(flags, "brand"));
  return { tier, inputs: { ...inputs }, ...(targets.length ? { targets } : {}), ...(brand ? { brand } : {}) };
}

/** A comma-separated list flag (`--lang es,fr`, `--scenes s1,s2`). */
export const listOf = (v) => String(v).split(",").map((s) => s.trim()).filter(Boolean);

/* ---------------------------------------------------------------- output */

/** A table of the preferred columns that the rows have, else of the first row's first five plain fields. */
export function tableRows(rows, preferred = []) {
  if (!rows.length) return [];
  const first = rows[0] ?? {};
  let cols = preferred.filter((k) => k in first);
  if (!cols.length) cols = Object.keys(first).filter((k) => ["string", "number", "boolean"].includes(typeof first[k])).slice(0, 5);
  return rows.map((r) => Object.fromEntries(cols.map((k) => [k, Array.isArray(r?.[k]) ? r[k].join(",") : show(r?.[k] ?? "")])));
}

/** The open gate's decisions, with their prices (RFC-0016 §7.4: `awaiting.decisions`). */
export function printGate(ctx, runId, awaiting) {
  const gate = awaiting?.gate ?? "gate";
  console.log(`Run ${t(runId)} is waiting at the "${t(gate)}" gate.`);
  const decisions = Array.isArray(awaiting?.decisions) ? awaiting.decisions : [];
  if (decisions.length) {
    ctx.table(decisions.map((d) => ({
      action: show(d.action),
      tier: show(d.tier ?? ""),
      price: d.priced ? (d.action === "raise" ? `new hold ${show(d.credits)} credits` : `${show(d.credits)} credits`) : "free",
    })));
  }
  console.log(`Decide with: sdm studio gate ${t(runId)} <action> [--tier <tier>]`);
}

/** One run view (RFC-0016 §7.4), or its JSON. */
export function printRun(ctx, run) {
  if (ctx.jsonMode) {
    ctx.print(run);
    return;
  }
  const parts = [`Run ${t(run.id)}`, `agent: ${t(run.agent_id)}`, `tier: ${t(run.tier)}`, `status: ${t(run.status)}`];
  if (run.stage) parts.push(`stage: ${t(run.stage)}`);
  if (run.progress !== undefined && run.progress !== null) parts.push(`progress: ${show(run.progress)}`);
  console.log(parts.join("  "));
  if (run.idempotent_replay) console.log("(the same purchase key was used before: this is that run, nothing new was bought)");
  const c = run.credits;
  if (c && typeof c === "object") {
    const soFar = typeof c.cancel_charge === "number" ? `, used so far ${show((c.spent ?? 0) + c.cancel_charge)}` : "";
    const back = typeof c.refunded === "number" && c.refunded > 0 ? ` (${show(c.refunded)} refunded)` : "";
    console.log(`Credits: held ${show(c.held ?? 0)}, ${soFar ? `charged ${show(c.spent ?? 0)}${back}${soFar}` : `charged ${show(c.spent ?? 0)}${back}`}${c.next_step !== undefined && c.next_step !== null ? `, next step ${show(c.next_step)}` : ""}`);
  }
  if (run.error) console.log(`Error: ${show(run.error)}`);
  if (run.status === "awaiting_approval" && run.awaiting) printGate(ctx, run.id, run.awaiting);
  if (run.final?.asset_id) {
    const f = run.final;
    const dims = f.width && f.height ? ` ${show(f.width)}x${show(f.height)}` : "";
    const secs = f.duration_s ? ` ${show(f.duration_s)}s` : "";
    console.log(`Final: asset ${t(f.asset_id)}${dims}${secs}. Download: sdm studio download ${t(run.id)}`);
  }
  const items = Array.isArray(run.outputs?.items) ? run.outputs.items : [];
  if (items.length) console.log(`Outputs: ${items.map((i) => t(i.asset_ref)).join(", ")}`);
  const still = run.status === "completed" ? stillScenes(run.report) : [];
  if (still.length) {
    console.log(`Still pictures, because their clips broke: ${still.map((s) => `${t(s.id)}${s.reason ? ` (${STILL_REASON[s.reason] ?? t(s.reason)})` : ""}`).join(", ")}`);
    console.log(`Make one move (priced first): sdm studio edit ${t(run.id)} --action regenerate_clip --scene <id>`);
  }
}

const STILL_REASON = { chosen: "you finished with stills", expired: "nobody chose within 7 days", automatic: "no one was asked" };

/**
 * ENG-577: the scenes a finished video shows as their picture because their clip broke, with why. A report older than the
 * reasons lists every still; a scene set to the still model has no reason and is left out (nothing broke).
 */
export function stillScenes(report) {
  if (!report || typeof report !== "object") return [];
  const stills = Array.isArray(report.scenes_as_stills) ? report.scenes_as_stills.filter((x) => typeof x === "string" && x !== "") : [];
  const reasons = report.still_reasons && typeof report.still_reasons === "object" && !Array.isArray(report.still_reasons) ? report.still_reasons : null;
  const ids = reasons ? stills.filter((id) => typeof reasons[id] === "string") : "still_reasons" in report ? [] : stills;
  return ids.map((id) => ({ id, reason: reasons?.[id] ?? null }));
}

/* ---------------------------------------------------------------- following a run */

/** Event-stream events as one line each: JSON lines with --json, else short progress lines. */
function eventPrinter(ctx, runId) {
  if (ctx.jsonMode) return (event, data) => console.log(JSON.stringify({ event, data }));
  return (event, data) => {
    if (event === "progress") {
      const d = data?.data && typeof data.data === "object" ? data.data : {};
      const what = d.message ?? d.label ?? d.role ?? data?.type ?? "";
      console.log(`  [${show(data?.seq ?? "")}] ${show(data?.step ?? "")}${what ? ` ${show(what)}` : ""}`);
    } else if (event === "state") {
      console.log(`  status: ${show(data?.status)}${data?.stage ? `  stage: ${show(data.stage)}` : ""}${data?.progress !== undefined && data?.progress !== null ? `  progress: ${show(data.progress)}` : ""}`);
    } else if (event === "gate") {
      printGate(ctx, runId, data?.awaiting);
    } else if (event === "done") {
      const s = t(data?.status);
      console.log(`Run ${t(runId)} ${s}.`);
      if (data?.status === "completed") console.log(`Next: sdm studio download ${t(runId)}, or sdm studio draft ${t(runId)} --text … --channel <id>`);
      if (data?.status === "failed") console.log(`See why: sdm studio status ${t(runId)}; try again: sdm studio retry ${t(runId)}`);
    } else if (event === "error") {
      console.error(`Event stream error: ${show(data?.error ?? data)}`);
    }
  };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MAX_EMPTY_STREAMS = 5;
/** A stream or download stops when no bytes arrive for this long; the server pings an event stream every 15 s. */
export const IDLE_MS = 60_000;

/**
 * The chunks of a response body, failing with `stalledMessage` when none arrives for `idleMs`. Ending early, or
 * failing, cancels the body.
 */
export async function* idleChunks(body, idleMs, stalledMessage) {
  const reader = body.getReader();
  try {
    for (;;) {
      let timer;
      let next;
      try {
        next = await Promise.race([
          reader.read(),
          new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(stalledMessage)), idleMs); }),
        ]);
      } finally {
        clearTimeout(timer);
      }
      if (next.done) return;
      yield next.value;
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}

/**
 * Follows a run on `GET …/runs/{id}/events` (A.4) until it waits at a gate or ends. Before each (re)connect it reads the
 * run, so a run that is already at a gate or finished returns at once, and a stream that closes early (the 15-minute
 * limit, a dropped connection) is reopened with `after_seq`. A stream that sends nothing (not even the server's ping)
 * for `idleMs` stops the follow with an error.
 *
 * @returns {Promise<{outcome: "gate"|"completed"|"failed"|"cancelled"|"error"}>}
 */
export async function followRun(ctx, runId, { quiet = false, idleMs = IDLE_MS } = {}) {
  const emit = quiet ? () => {} : eventPrinter(ctx, runId);
  let afterSeq;
  let empty = 0;
  for (let first = true; ; first = false) {
    const run = await ctx.api("GET", runPath(runId));
    if (run.status === "awaiting_approval" && run.awaiting) {
      emit("gate", { awaiting: run.awaiting });
      return { outcome: "gate" };
    }
    if (FINISHED.has(run.status)) {
      emit("done", { status: run.status });
      return { outcome: run.status };
    }
    if (first) {
      emit("state", { status: run.status, stage: run.stage, progress: run.progress });
      // Follow from what the run view already shows; the stream sends the rows after it.
      const seqs = (Array.isArray(run.events) ? run.events : []).map((e) => e?.seq).filter(Number.isSafeInteger);
      if (seqs.length) afterSeq = Math.max(...seqs);
    }
    const res = await ctx.stream("GET", `${runPath(runId)}/events`, { query: { after_seq: afterSeq } });
    let got = 0;
    const stalled = `the event stream of run ${runId} sent nothing for ${idleMs / 1000} s (the server pings every 15 s), so ` +
      `the connection looks stalled. Check the run with sdm studio status ${runId}`;
    for await (const { event, data } of parseSSE(res.body ? idleChunks(res.body, idleMs, stalled) : [])) {
      got++;
      if (event === "progress") {
        if (Number.isSafeInteger(data?.seq)) afterSeq = Math.max(afterSeq ?? 0, data.seq);
        emit(event, data);
      } else if (event === "state") {
        emit(event, data);
      } else if (event === "gate") {
        emit(event, data);
        return { outcome: "gate" };
      } else if (event === "done") {
        if (!FINISHED.has(data?.status)) break; // the stream's own time limit: reconnect
        emit(event, data);
        return { outcome: data.status };
      } else if (event === "error") {
        emit(event, data);
        return { outcome: "error" };
      }
    }
    if (got) empty = 0;
    else if (++empty > MAX_EMPTY_STREAMS) throw new Error(`the event stream of run ${runId} keeps closing; check it with sdm studio status ${runId}`);
    else await sleep(1000 * empty);
  }
}

/** watch / run --watch exit codes: 0 at a gate or completed, 1 failed, cancelled or a stream error. */
export const followExitCode = ({ outcome }) => (outcome === "gate" || outcome === "completed" ? 0 : 1);

/* ---------------------------------------------------------------- downloads */

const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;
const EXT_BY_TYPE = {
  "video/mp4": "mp4", "video/webm": "webm", "video/quicktime": "mov",
  "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif",
  "audio/mpeg": "mp3", "audio/wav": "wav", "audio/x-wav": "wav", "audio/mp4": "m4a", "audio/aac": "aac", "audio/ogg": "ogg",
  "application/json": "json", "text/vtt": "vtt", "text/plain": "txt",
};

/** The file extension: from the server's `content-disposition` file name, else its content type, else `bin`. */
export function extensionOf(headers) {
  const named = /filename="?([^";]+)"?/i.exec(headers.get("content-disposition") ?? "")?.[1] ?? "";
  const fromName = named.includes(".") ? named.split(".").pop().toLowerCase() : "";
  if (/^[a-z0-9]{1,10}$/.test(fromName)) return fromName;
  const type = (headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
  return EXT_BY_TYPE[type] ?? "bin";
}

/**
 * Streams `GET /api/v1/media/assets/{id}/content` (§8) to `<outDir>/<id>.<ext>`. The file name is generated from the
 * asset id (checked to be a plain name) and the type, so a server value can never place it outside `outDir`.
 * The bytes go to a new temporary file first (`wx`: never an existing file or a link planted there), which is
 * removed when the download fails or no bytes arrive for `idleMs`. No URL is ever read or printed.
 */
export async function downloadAsset(ctx, assetId, outDir, { idleMs = IDLE_MS } = {}) {
  if (typeof assetId !== "string" || !SAFE_ID.test(assetId) || assetId.includes("..")) {
    throw new UsageError(`Invalid asset id: ${JSON.stringify(t(assetId))}`);
  }
  const res = await ctx.stream("GET", `/api/v1/media/assets/${encodeIdSegment(assetId)}/content`);
  if (!res.body) throw new Error(`asset ${assetId} came back with no content`);
  const dir = resolve(outDir);
  await mkdir(dir, { recursive: true });
  const name = `${assetId}.${extensionOf(res.headers)}`;
  const path = join(dir, name);
  const part = join(dir, `.${name}.${randomUUID()}.part`);
  let file;
  try {
    file = await open(part, "wx", 0o600);
  } catch (err) {
    await res.body.cancel().catch(() => {});
    throw err;
  }
  try {
    const stalled = `the download of ${assetId} stalled: no data for ${idleMs / 1000} s. Nothing was saved; try again.`;
    await pipeline(idleChunks(res.body, idleMs, stalled), file.createWriteStream());
    const bytes = (await stat(part)).size;
    const declared = res.headers.get("content-length");
    if (declared !== null && !res.headers.get("content-encoding") && Number(declared) !== bytes) {
      throw new Error(`incomplete download of ${assetId}: ${bytes} of ${declared} bytes`);
    }
    await rename(part, path);
    return { asset_id: assetId, path, bytes, content_type: res.headers.get("content-type") };
  } catch (err) {
    await file.close().catch(() => {});
    await rm(part, { force: true });
    throw err;
  }
}

/* ---------------------------------------------------------------- errors */

/**
 * A clearer message for the AI Studio refusals a person can act on (RFC-0016 §5, §6, A.5), or null for the rest
 * (cli.js prints those as `API error <status>: <message>`).
 */
export function studioErrorHint(err) {
  if (!(err instanceof ApiError)) return null;
  const b = err.body && typeof err.body === "object" ? err.body : {};
  const n = (v) => (isCredits(v) ? String(v) : "?");
  switch (b.code) {
    case "insufficient_scope": {
      const scope = t(b.requiredScope ?? "studio");
      if (scope === "studio") {
        return 'API error 403: this API key does not hold the "studio" scope. AI Studio over the API is opt-in, and a ' +
          'key\'s scopes are fixed when it is created: create a new key with "AI Studio" ticked in Studio > Developers (a key ' +
          "with it can never approve posts), then log in with it (sdm login).";
      }
      return `API error 403: this API key does not hold the "${scope}" scope: create a key with "${scope}" ticked in Studio > Developers.`;
    }
    case "PRICE_CHANGED":
      return `API error 409: the price changed: it is now ${n(b.price_credits)} credits at most. Nothing was bought. ` +
        "Run the command again to see and confirm the new price.";
    case "READINESS_REQUIRED":
      return "API error 422: this workspace needs a planned brief before any price or run. Plan it (free) with " +
        'sdm studio plan "<idea>", answer its questions, then run sdm studio run <agent> --intake <id> (no ' +
        "--input: the server uses the plan's own inputs). Nothing was bought.";
    case "INTAKE_QUOTE_CHANGED":
      return "API error 409: the planning quote changed in between. Nothing was spent; run sdm studio plan again.";
    case "INTAKE_NOT_FOUND":
      return "API error 404: no plan with this id in this workspace. Plan the brief again with sdm studio plan.";
    case "PRICE_REQUIRED":
      return "API error 400: the server needs the agreed price with this request. Nothing was bought.";
    case "AI_STUDIO_DAILY_CREDIT_CAP":
      return `API error 402: today's AI Studio credit limit for this workspace is reached (${t(b.error ?? "")}). ` +
        "Nothing was bought. It resets at 00:00 UTC; an OWNER sets the workspace limit in Studio.";
    case "API_KEY_DAILY_CREDIT_CAP": {
      // ASOS-920: a hold above what the key has left is not "the cap is reached" (stage: "0 of 300 used" for a 340-credit hold).
      const [cap, used, want] = [b.cap_credits, b.used_credits, b.requested_credits];
      if (isCredits(cap) && isCredits(used) && isCredits(want) && used < cap) {
        const room = used > 0 ? `the ${cap - used} left today under this API key's daily cap of ${cap} credits (${used} used)` : `this API key's daily cap of ${cap} credits`;
        return `API error 402: this holds up to ${want} credits, more than ${room}. Nothing was bought. ` +
          (want > cap ? "A key's cap can only be lowered, so this needs a new key with a higher cap, or a cheaper tier or a shorter video."
            : "The cap resets at 00:00 UTC; a cheaper tier or a shorter video may fit now.");
      }
      return `API error 402: this API key's daily credit cap is reached: ${n(used)} of ${n(cap)} ` +
        "credits used today. Nothing was bought. It resets at 00:00 UTC; a key's cap can only be lowered, so a higher " +
        "cap needs a new key.";
    }
    case "ai_budget_reached":
      return "API error 429: the daily AI budget of this environment is reached. Nothing was bought. Try again after 00:00 UTC.";
    case "KEY_OWNER_REQUIRED":
      return "API error 403: this API key has no owner (an old key), so it cannot use AI Studio: create a new key in Studio > Developers.";
    case "INVALID_INPUTS": {
      const fields = b.fields;
      const lines = Array.isArray(fields)
        ? fields.map((f) => `  - ${show(f?.path ?? f?.field ?? "")}: ${show(f?.message ?? f)}`)
        : fields && typeof fields === "object"
          ? Object.entries(fields).map(([k, v]) => `  - ${t(k)}: ${show(v)}`)
          : [];
      return [`API error ${err.status}: ${t(b.error ?? "the inputs do not fit this agent")}`, ...lines,
        "See the agent's input fields: sdm studio agent <id>"].join("\n");
    }
    default:
      return safetyErrorHint(err); // ASOS-978, else null
  }
}
