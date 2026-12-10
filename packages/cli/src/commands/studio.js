import { parseFlags } from "../lib/flags.js";
import { ApiError, UsageError } from "../lib/http.js";
import { sanitizeText } from "../lib/format.js";
import { encodeIdSegment } from "../lib/ids.js";
import { confirmAction, confirmSpend, maxCreditsOf, purchaseKey, sayFor } from "../lib/spend.js";
import {
  STUDIO, runPath, briefOf, brandOf, valueOf, readJsonObject, listOf, tableRows, printGate, printRun,
  followRun, followExitCode, downloadAsset, studioErrorHint,
} from "../lib/studio.js";
import { UploadError, assetView, openUpload, uploadOpened } from "../lib/upload.js";
import { prompt } from "../lib/prompt.js";

/**
 * `sdm studio <command>`: AI Studio over an API key (RFC-0016 §12), against `/api/v1/ai-studio/*` (Appendix A).
 * Paid commands quote first, show the expected and maximum credits, and confirm (lib/spend.js); AI Studio never
 * publishes: `draft` makes draft posts that still need `sdm submit` and an approval with an approve-only key.
 */

const t = sanitizeText;

/** ASOS-917: what cancelling charges, from the run view's `cancel_charge` (the new credits a cancel takes now). `spent` stays 0 until
 * the run settles, so "0 credits spent so far" was shown and then the cancel charged 92 (stage run sr_af72f772, 2026-12-05). */
function cancelNotice(runId, status, c) {
  const held = c.held ?? 0;
  const spent = c.spent ?? 0;
  if (typeof c.cancel_charge !== "number") {
    return `Run ${t(runId)} is ${t(status)}: ${t(spent)} credits spent so far, ${t(held)} held. Cancelling keeps what was spent so far.`;
  }
  const before = spent > 0 ? ` (${t(spent)} credits were charged before this)` : "";
  return `Run ${t(runId)} is ${t(status)}: cancelling now charges ${t(c.cancel_charge)} credits for the work done so far, at most the ${t(held)} held${before}. The rest of the hold is released.`;
}
const BRIEF_FLAGS = ["inputs-file", "input", "intake", "tier", "target", "brand"];
const INPUT_HELP = `  --inputs-file <f.json>     The agent's inputs as a JSON object (see sdm studio agent <id>).
  --input <key>=<value>      One input; repeatable, and wins over --inputs-file. The value is read as
                              JSON when it parses (30, true, ["a"]), else as text.
  --intake <si_…>            A plan from sdm studio plan, instead of inputs: its id is sent with the
                              price and the run, and the server uses the plan's own inputs (not with
                              --input or --inputs-file).
  --tier <tier>              draft | standard | premium | animatic (default animatic).`;
const BRIEF_HELP = `${INPUT_HELP}
  --target <network>:<aspect>  A network the video is for, e.g. instagram:9:16; repeatable.
  --brand none|profile:<id>  The brand for this run (default: none).`;
const SPEND_HELP = `  --yes                      Skip the y/N prompt; only together with --max-credits.
  --max-credits <N>          The most this command may hold. Refused when the maximum is above N.
                              Without a terminal, both --yes and --max-credits are required.`;
const id1 = (flags, what, usage) => {
  const v = flags._[0];
  if (!v) throw new UsageError(`Missing <${what}>. Usage: ${usage}`);
  return v;
};
const credits = (v, what) => {
  if (!Number.isSafeInteger(v) || v < 0) throw new Error(`The server returned no usable price for ${what}; nothing was bought.`);
  return v;
};
const notConfirmed = (ctx) => {
  sayFor(ctx)("Not confirmed; nothing was bought or changed.");
  return 0;
};

async function estimate(ctx, agentId, brief) {
  const body = brief.intake_id ? { tier: brief.tier, intake_id: brief.intake_id } : { tier: brief.tier, inputs: brief.inputs };
  return ctx.api("POST", `${STUDIO}/agents/${encodeIdSegment(agentId)}/estimate`, { body });
}

/**
 * The brief of estimate and run: from the flags, or with --intake a plan's id and NO inputs: the server uses the plan's
 * stored inputs (RFC-0016 Amendment 1). The plan is read first to show it and to refuse one made for another agent.
 */
async function briefFor(ctx, agentId, flags) {
  const intakeId = valueOf(flags, "intake");
  if (intakeId === undefined) return briefOf(flags);
  if (flags.input !== undefined || flags["inputs-file"] !== undefined) {
    throw new UsageError("--intake uses the plan's own inputs: leave out --input and --inputs-file (to change the brief, plan again).");
  }
  const { inputs: _none, ...brief } = briefOf(flags);
  const plan = await ctx.api("GET", `${STUDIO}/intake/${encodeIdSegment(intakeId)}`);
  if (typeof plan?.agent_id === "string" && plan.agent_id !== agentId) {
    throw new UsageError(`Plan ${t(intakeId)} is for agent ${t(plan.agent_id)}: run sdm studio run ${t(plan.agent_id)} --intake ${t(intakeId)}.`);
  }
  const summary = plan?.plan_summary ?? plan?.agent_reason;
  if (summary) sayFor(ctx)(`Plan ${t(intakeId)}: ${t(summary)}`);
  return { ...brief, intake_id: intakeId };
}

/** One shell word: bare when it is plain, else single-quoted. */
const shellArg = (s) => (/^[A-Za-z0-9_.:,/@+=-]+$/.test(s) ? s : `'${s.replace(/'/g, "'\\''")}'`);

/** `--answer key=value` as the two turns Studio sends for an answered question; a number answer stays a number. */
function answerTurns(raw) {
  const eq = typeof raw === "string" ? raw.indexOf("=") : -1;
  if (eq <= 0) throw new UsageError(`--answer needs key=value, e.g. --answer tone=playful (got ${JSON.stringify(t(raw === true ? "" : raw))}).`);
  const key = raw.slice(0, eq);
  const text = raw.slice(eq + 1);
  const value = /^-?\d+(\.\d+)?$/.test(text) ? Number(text) : text;
  // ASOS-992: a setting (`setting:video_model`, …) is one person turn, as Studio's Change details controls send it
  if (key.startsWith("setting:")) return [{ role: "person", text, answer_key: key }];
  return [{ role: "assistant", text: "", answer_key: key }, { role: "person", text, answer_key: key, value }];
}

/**
 * ASOS-992: the plan settings Studio's plan card changes (`setting:<key>` person turns): the clips' video model, the number
 * of scenes, the voice and the tier. Sent after the answers, so the plan is planned and priced again with them.
 */
const SETTING_FLAGS = [["video-model", "video_model"], ["scene-count", "scene_count"], ["voice", "voice"], ["tier", "tier"]];
function settingTurns(flags) {
  return SETTING_FLAGS.flatMap(([flag, key]) => {
    const v = valueOf(flags, flag);
    if (v === undefined) return [];
    if (!v.trim()) throw new UsageError(`--${flag} requires a value.`);
    if (key === "scene_count" && !/^\d+$/.test(v.trim())) throw new UsageError("--scene-count needs a whole number of scenes.");
    return [{ role: "person", text: v.trim(), answer_key: `setting:${key}` }];
  });
}

/** `--resolve <conflict id>=<words>`: the person turn that settles one of a plan's conflicts (its `resolves`). */
function resolveTurn(raw) {
  const eq = typeof raw === "string" ? raw.indexOf("=") : -1;
  if (eq <= 0 || !raw.slice(eq + 1).trim()) throw new UsageError('--resolve needs <conflict id>=<your choice>, e.g. --resolve c1="keep 30 seconds".');
  return [{ role: "person", text: raw.slice(eq + 1).trim(), resolves: raw.slice(0, eq) }];
}

const ATTACH_KINDS = new Set(["image", "video", "audio", "document"]);
/**
 * ASOS-992: what the plan works from, as Studio's attach button sends it: `--attach [kind:]<assetId>[=<name>]` (a file from
 * the media library or a made image; kind image when left out) and `--link <url>`. At most 6 together.
 */
function attachmentsOf(flags) {
  const files = (flags.attach ?? []).map((raw) => {
    if (typeof raw !== "string" || !raw.trim()) throw new UsageError("--attach requires [kind:]<assetId>[=<name>].");
    const eq = raw.indexOf("=");
    const ref = (eq > 0 ? raw.slice(0, eq) : raw).trim();
    const name = eq > 0 ? raw.slice(eq + 1).trim() : "";
    const colon = ref.indexOf(":");
    const kind = colon > 0 ? ref.slice(0, colon) : "image";
    const assetId = colon > 0 ? ref.slice(colon + 1) : ref;
    if (!ATTACH_KINDS.has(kind)) throw new UsageError(`--attach kind must be image, video, audio or document (got ${JSON.stringify(t(kind))}).`);
    if (!/^[\w.-]{1,64}$/.test(assetId)) throw new UsageError(`--attach needs an asset id (got ${JSON.stringify(t(assetId))}).`);
    return { kind, asset_id: assetId, ...(name ? { name: name.slice(0, 200) } : {}) };
  });
  const links = (flags.link ?? []).map((raw) => {
    if (typeof raw !== "string" || !/^https:\/\//i.test(raw.trim())) throw new UsageError("--link needs a public https:// address.");
    return { kind: "url", url: raw.trim() };
  });
  const all = [...files, ...links];
  if (all.length > 6) throw new UsageError("At most 6 attachments and links together.");
  return all;
}

/** ASOS-926 (ENG-593): `--cast keep|decide|<words>` as the one person turn Studio's cast buttons send (`setting:cast`). */
function castTurn(raw) {
  if (raw === undefined) return [];
  const text = typeof raw === "string" ? raw.trim() : "";
  if (!text) throw new UsageError('--cast needs keep, decide or your words, e.g. --cast "add regulars at the stall".');
  if (text.length > 300) throw new UsageError("--cast takes at most 300 characters.");
  return [{ role: "person", answer_key: "setting:cast", text }];
}

/** A story's cast (the plan's `plan_cast`): each person, who chose it, its cast sheets and their share, and how to change it. */
function printCast(cast) {
  const members = (Array.isArray(cast?.members) ? cast.members : []).filter((m) => typeof m?.label === "string" && m.label.trim());
  if (!members.length) return false;
  const whose = cast.origin === "you" ? "your cast" : cast.confirmed ? "the Studio's cast, kept" : "the Studio's cast";
  console.log(`Who is in it (${whose}):`);
  for (const m of members.slice(0, 12)) {
    const about = [m.role && String(m.role).toLowerCase() !== String(m.label).toLowerCase() ? m.role : "", m.part].filter(Boolean).map((x) => t(x)).join(" · ");
    const tags = m.presence === "extra" && m.sheet === false ? "in the background" : [m.speaks ? "speaks" : "no lines", m.sheet === false ? "no face sheet" : "same face in every scene"].join(", ");
    console.log(`  ${t(m.label)}${about ? ` · ${about}` : ""} (${tags})`);
  }
  if (members.length > 12) console.log(`  and ${members.length - 12} more`);
  const sheets = Number.isSafeInteger(cast.sheets) ? cast.sheets : members.filter((m) => m.sheet !== false).length;
  console.log(`  ${sheets} face sheet${sheets === 1 ? "" : "s"}${Number.isSafeInteger(cast.credits) ? `: about ${cast.credits} credits of the price` : ""}.`);
  const asks = cast.ask === true && cast.confirmed !== true;
  if (asks) console.log(`The planner asks: ${t(cast.question || "Who should be in it?")}`);
  if (asks || cast.confirmed !== true) {
    console.log('Keep it, leave it to the Studio or change it: run the same command again with --cast keep, --cast decide or --cast "<your words>" (it is planned and priced again).');
  } else console.log('Change it: run the same command again with --cast "<your words>".');
  return asks;
}

function printPlan(plan) {
  // Only a brief-contract workspace sends readiness; there only `ready` can be priced (a null state is not ready).
  const readiness = plan.readiness && typeof plan.readiness === "object" ? plan.readiness : null;
  const notReady = readiness !== null && readiness.state !== "ready";
  console.log(`Plan ${t(plan.id)} for agent ${t(plan.agent_id)}${readiness ? ` (readiness: ${t(readiness.state ?? "not checked")})` : ""}.`);
  const summary = plan.plan_summary ?? plan.agent_reason;
  if (summary) console.log(t(summary));
  const inputs = plan.brief?.inputs && typeof plan.brief.inputs === "object" ? plan.brief.inputs : {};
  console.log("Brief:");
  for (const [k, v] of Object.entries(inputs)) console.log(`  ${t(k)}: ${t(typeof v === "object" ? JSON.stringify(v) : v).slice(0, 100)}`);
  const missing = Array.isArray(plan.missing) ? plan.missing : [];
  if (missing.length) console.log(`Missing: ${missing.map((m) => t(typeof m === "object" ? JSON.stringify(m) : m)).join(", ")}`);
  for (const w of Array.isArray(plan.warnings) ? plan.warnings : []) console.log(`Warning: ${t(typeof w === "object" ? JSON.stringify(w) : w)}`);
  const castAsks = plan.plan_cast && typeof plan.plan_cast === "object" ? printCast(plan.plan_cast) : false;
  if (notReady) {
    if (plan.ask && typeof plan.ask === "object") printAsk(plan);
    else console.log("This plan is not ready to run. Add the missing details to the idea, then plan again. Nothing was spent.");
    return;
  }
  const targets = (Array.isArray(plan.brief?.targets) ? plan.brief.targets : [])
    .filter((x) => typeof x?.network === "string" && typeof x?.aspect_ratio === "string")
    .map((x) => ` --target ${shellArg(t(`${x.network}:${x.aspect_ratio}`))}`).join("");
  if (castAsks) {
    console.log("Nothing was spent or started. Answer who is in it with --cast first; the plan then prints the command to start it.");
    return;
  }
  console.log("Nothing was spent. Start it (it shows the price and asks first):");
  console.log(`  sdm studio run ${shellArg(t(plan.agent_id))} --intake ${shellArg(t(plan.id))}${targets}`);
}

function printAsk(res) {
  const a = res.ask;
  const key = t(a.key);
  console.log(`The planner asks (answer key "${key}"): ${t(a.text ?? a.question ?? "")}`);
  if (a.photo && typeof a.photo === "object" && typeof a.photo.asset_id === "string") {
    console.log(`  About the attached photo ${t(a.photo.asset_id)}${a.photo.name ? ` (${t(a.photo.name)})` : ""}.`);
  }
  if (a.why) console.log(`  Why: ${t(a.why)}`);
  for (const o of Array.isArray(a.options) ? a.options : []) {
    const value = typeof o === "object" && o !== null ? o.value : o;
    const label = typeof o === "object" && o !== null ? o.label : "";
    console.log(`  --answer ${shellArg(t(`${a.key}=${value}`))}${label ? `   ${t(label)}` : ""}`);
  }
  if (a.other || !(Array.isArray(a.options) && a.options.length)) console.log(`  --answer ${key}="<your own words>"`);
  // ENG-643: a question asked after Studio watched an attached video carries that call's charge
  const charged = Number(res.charged_credits) > 0 ? `This step cost ${Number(res.charged_credits)} credits; nothing was started` : "Nothing was spent or started";
  console.log(`${charged}. Answer by running the same command again with --answer ${key}=<answer> added (keep any earlier --answer flags).`);
}

function sayReadiness(ctx, quote) {
  const r = quote?.spend_readiness;
  if (r && typeof r === "object") sayFor(ctx)(`Spend check: ${t(r.status)}${r.reason ? ` (${t(r.reason)})` : ""}`);
}

const SUBCOMMANDS = [
  {
    name: "agents",
    usage: "sdm studio agents",
    summary: "List the agents you can run, with tiers and prices",
    help: "Lists the AI Studio agents this workspace can run, by use case, with their tiers and price range.",
    async run(flags, ctx) {
      const res = await ctx.api("GET", `${STUDIO}/agents`);
      if (ctx.jsonMode) return ctx.print(res);
      const agents = Array.isArray(res?.groups) ? res.groups.flatMap((g) => g.agents ?? []) : (res?.agents ?? []);
      ctx.table(agents.map((a) => ({
        id: a.id, name: a.name, use_case: a.use_case, status: a.status, tiers: (a.tiers ?? []).join(","),
        price: a.price_range ? `${a.price_range.min}-${a.price_range.max} credits/${a.price_range.unit}` : "",
      })));
      console.log("Details and input fields: sdm studio agent <id>");
    },
  },
  {
    name: "agent",
    usage: "sdm studio agent <agentId>",
    summary: "Show one agent and its input fields",
    help: "Shows one agent with its gates, tiers and input fields (its input_schema).",
    async run(flags, ctx) {
      const id = id1(flags, "agentId", this.usage);
      const a = await ctx.api("GET", `${STUDIO}/agents/${encodeIdSegment(id)}`);
      if (ctx.jsonMode) return ctx.print(a);
      console.log(`${t(a.name)} (${t(a.id)} v${t(a.version)}, ${t(a.status)})`);
      if (a.summary) console.log(t(a.summary));
      console.log(`Tiers: ${t((a.tiers ?? []).join(", "))}   Gates: ${t((a.gates ?? []).join(", ") || "none")}`);
      const schema = a.input_schema ?? {};
      const required = new Set(schema.required ?? []);
      console.log("Inputs:");
      ctx.table(Object.entries(schema.properties ?? {}).map(([field, p]) => ({
        field, type: Array.isArray(p?.type) ? p.type.join("|") : (p?.type ?? (p?.enum ? "enum" : "")),
        required: required.has(field) ? "yes" : "",
        description: String(p?.description ?? (p?.enum ? p.enum.join(", ") : "")).slice(0, 80),
      })));
    },
  },
  {
    name: "options",
    usage: "sdm studio options",
    summary: "Models, voices, presenters and targets",
    help: "Lists the Image & Video models (with their kind), voices, voice languages, stock presenters and the network targets a run can name. Saved presenters: sdm studio avatars; brand profiles: sdm studio brands.",
    async run(flags, ctx) {
      const res = await ctx.api("GET", `${STUDIO}/options`);
      if (ctx.jsonMode) return ctx.print(res);
      const cols = { models: ["id", "kind", "label", "name"], voices: ["id", "label", "name", "gender"], voiceLanguages: ["code", "label", "native", "preview"], presenters: ["id", "label", "name"], targets: ["network", "aspect_ratio", "label"] };
      for (const [section, preferred] of Object.entries(cols)) {
        console.log(`\n${section === "voiceLanguages" ? "Voice languages" : `${section[0].toUpperCase()}${section.slice(1)}`}:`);
        ctx.table(tableRows(Array.isArray(res?.[section]) ? res[section] : [], preferred));
      }
    },
  },
  {
    name: "avatars",
    usage: "sdm studio avatars",
    summary: "Your saved presenters (their ids for --presenter)",
    help: `Lists the presenters saved in Studio (custom avatars), newest first. Use an id with sdm studio plan --presenter
<id> or a generation's avatarId. One that is not usable needs its photo permission recorded in Studio > Media (an API key
never records consent).`,
    async run(flags, ctx) {
      const res = await ctx.api("GET", `${STUDIO}/avatars`);
      if (ctx.jsonMode) return ctx.print(res);
      const rows = Array.isArray(res?.avatars) ? res.avatars : [];
      if (!rows.length) return console.log("No saved presenters. Save one in Studio > Presenters.");
      ctx.table(rows.map((a) => ({ id: a.id, name: a.name, voice: a.voice, language: a.language, usable: a.usable ? "yes" : `no (${a.unavailableReason ?? "unavailable"})` })));
    },
  },
  {
    name: "brands",
    usage: "sdm studio brands",
    summary: "Your brand profiles (their ids for --brand profile:<id>)",
    help: "Lists the brand profiles a plan or run can use: the brand kit first, then each researched site. Use one with --brand profile:<id>.",
    async run(flags, ctx) {
      const res = await ctx.api("GET", `${STUDIO}/brands`);
      if (ctx.jsonMode) return ctx.print(res);
      const rows = Array.isArray(res?.brands) ? res.brands : [];
      if (!rows.length) return console.log("No brand profiles. Set up the brand kit in Studio > Brand.");
      ctx.table(rows.map((b) => ({ id: b.id, name: b.name, source: b.source, tagline: b.tagline ?? "" })));
    },
  },
  {
    name: "limits",
    usage: "sdm studio limits",
    summary: "Today's credit cap, what remains and what is held",
    help: "Today's AI Studio credit limit for the workspace, what remains and what is held, in credits.",
    async run(flags, ctx) {
      const res = await ctx.api("GET", `${STUDIO}/spend-limits`);
      if (ctx.jsonMode) return ctx.print(res);
      for (const [k, v] of Object.entries(res ?? {})) console.log(`${t(k)}: ${t(typeof v === "object" ? JSON.stringify(v) : v)}`);
    },
  },
  {
    name: "plan",
    usage: 'sdm studio plan "<idea>" [--platform p]... [--language l] [--duration s] [--aspect r] [--agent id] [--attach [kind:]asset[=name]]... [--link url]... [--presenter id] [--site url] [--blueprint asset [--blueprint-cast id]] [--brand none|profile:id] [--details-file f.json] [--answer key=value]... [--resolve id=words]... [--cast keep|decide|words] [--video-model id] [--scene-count n] [--voice v] [--tier t]',
    summary: "Plan the brief: AI Studio's questions, then a plan (a few credits; starts nothing)",
    help: `Plans a video brief from your idea. Each question or plan is charged as AI text (usually about 1 credit, at
most the quote the server shows, 10 today); it never starts a run. Pass --max-credits N to allow it: the command
refuses when the server's quote is above N. Without --max-credits it plans only when planning is free. Some
workspaces refuse every price and run (READINESS_REQUIRED) until the brief is planned. AI Studio picks the
agent and asks a few questions first: each answer it needs is printed as an --answer flag. Run the same
command again with the answers added, oldest first, until it prints a plan. The plan's command,
sdm studio run <agent> --intake <id>, sends the plan's id and no inputs (the server uses the plan's own);
it prices and asks before spending.

Options:
  --platform <network>   A network it is for (instagram, youtube, …); repeatable, at most 10.
  --language <code>      The language code: en-IN, en-US, hi-IN, mr-IN, bn-IN, ta-IN, te-IN, kn-IN,
                          gu-IN, ml-IN or pa-IN.
  --duration <seconds>   The length (the planner takes 15 to 180 seconds).
  --aspect <ratio>       9:16, 16:9, 1:1 or 4:5.
  --agent <id>           An agent to prefer (see sdm studio agents).
  --attach [kind:]<assetId>[=<name>]
                         A file to plan with, as Studio's attach button: a photo of a character, product,
                          place or style (kind image, the default), a video or sound to remake or cut, or a
                          document. An uploaded file (sdm studio upload) or a made image (sdm studio
                          generation <id>). The planner asks how to use each photo, e.g. --answer
                          photo:…=character:Mike. Its permission must already be recorded in Studio > Media
                          (a generated picture needs none); an API key never records consent. Repeatable.
  --link <url>           A public https:// page to plan with; repeatable (at most 6 with --attach).
  --presenter <id>       A saved presenter (sdm studio avatars): the plan is a presenter video.
  --site <url>           A public https:// site the planner researches for facts.
  --blueprint <assetId>  Remake a saved blueprint ("Make one like this"); the idea may then be left out.
  --blueprint-cast <id>  With --blueprint: the cast to use instead of the source's.
  --brand none|profile:<id>
                         The brand for the plan (sdm studio brands); default none.
  --details-file <f.json> Details you already know: {audience, era, locations, story_time, budget_cap, tier}.
  --answer <key>=<value> The answer to a question, by its key; repeatable, in the order asked. A number
                          is sent as a number. A setting:<key> answer is sent as one setting turn.
  --resolve <id>=<words> Settle one of the plan's conflicts (its id) in your words; repeatable.
  --cast <keep|decide|words>
                         A story's cast (who is in it, printed with the plan): keep it, leave it to the
                          Studio, or change it in your words ("add regulars at the stall"; at most 300
                          characters). Sent after the answers; the plan is planned and priced again.
  --video-model <id>     The clips' video model, e.g. fal/fal-ai/kling-video/o3/pro/image-to-video or
                          google/veo-3.1 (sdm studio options; a name like "Kling O3 pro" works too).
  --scene-count <n>      The number of scenes (a story or an ad).
  --voice <v>            The voice: male, female or a voice id from sdm studio options.
  --tier <tier>          draft | standard | premium | animatic (the price follows it).
                          The four settings are sent after --cast, as Studio's plan card sends them.
  --max-credits <N>      The most one planning step may cost. Refused when the server's quote is above N.
  --json                 Print the question or the plan as JSON.`,
    allowed: ["platform", "language", "duration", "aspect", "agent", "attach", "link", "presenter", "site", "blueprint", "blueprint-cast", "brand", "details-file", "answer", "resolve", "cast", "video-model", "scene-count", "voice", "tier", "max-credits"],
    repeatable: ["platform", "answer", "attach", "link", "resolve"],
    async run(flags, ctx) {
      const idea = flags._.join(" ").trim();
      const blueprint = valueOf(flags, "blueprint");
      const blueprintCast = valueOf(flags, "blueprint-cast");
      if (blueprintCast !== undefined && blueprint === undefined) throw new UsageError("--blueprint-cast goes with --blueprint.");
      for (const [flag, v] of [["blueprint", blueprint], ["blueprint-cast", blueprintCast], ["presenter", valueOf(flags, "presenter")]]) {
        if (v !== undefined && !/^[\w.-]{1,64}$/.test(v)) throw new UsageError(`--${flag} needs an id.`);
      }
      if (blueprint === undefined && idea.length < 10) throw new UsageError(`Describe the video in at least 10 characters. Usage: ${this.usage}`);
      const site = valueOf(flags, "site");
      if (site !== undefined && !/^https:\/\//i.test(site.trim())) throw new UsageError("--site needs a public https:// address.");
      const attachments = attachmentsOf(flags);
      const brand = brandOf(valueOf(flags, "brand"));
      const detailsFile = valueOf(flags, "details-file");
      const details = detailsFile !== undefined ? readJsonObject(detailsFile, "--details-file") : undefined;
      const platforms = (flags.platform ?? []).map((p) => {
        if (typeof p !== "string" || !p.trim()) throw new UsageError("--platform requires a value.");
        return p.trim();
      });
      const duration = valueOf(flags, "duration");
      if (duration !== undefined && !/^\d+$/.test(duration)) throw new UsageError("--duration needs whole seconds.");
      const [language, aspect, agent] = ["language", "aspect", "agent"].map((f) => valueOf(flags, f));
      const turns = [...(flags.answer ?? []).flatMap(answerTurns), ...(flags.resolve ?? []).flatMap(resolveTurn), ...castTurn(valueOf(flags, "cast")), ...settingTurns(flags)];
      const status = await ctx.api("GET", `${STUDIO}/intake`);
      if (status?.enabled !== true) {
        console.error("Guided planning is off for this workspace (enabled: false), so it cannot plan here. Nothing was spent. Start runs with sdm studio run <agent> --input … (see sdm studio agent <id>).");
        return 1;
      }
      if (status.available === false) {
        console.error("Guided planning is not available right now. Nothing was spent; try again later.");
        return 1;
      }
      const quote = status.quote;
      if (!quote || typeof quote.mode !== "string" || !Number.isSafeInteger(quote.estimatedCredits)) {
        console.error("The server sent no planning quote. Nothing was spent; try again.");
        return 1;
      }
      const maxRaw = valueOf(flags, "max-credits");
      if (maxRaw !== undefined && !/^\d+$/.test(maxRaw)) throw new UsageError("--max-credits needs a whole number of credits.");
      const maxCredits = maxRaw === undefined ? 0 : Number(maxRaw);
      if (status.free_readiness !== true && quote.mode === "on" && quote.estimatedCredits > maxCredits) {
        console.error(`Refusing: the server says one planning step may cost up to ${t(quote.estimatedCredits)} credits, above --max-credits ${maxCredits}. Nothing was spent; pass --max-credits ${t(quote.estimatedCredits)} to allow it.`);
        return 1;
      }
      const body = {
        ...(idea ? { idea } : {}),
        ...(blueprint !== undefined ? { inputs: { source_blueprint_asset: blueprint, ...(blueprintCast !== undefined ? { cast_ref: blueprintCast } : {}) } } : {}),
        ...(valueOf(flags, "presenter") !== undefined ? { avatar_id: valueOf(flags, "presenter") } : {}),
        ...(site !== undefined ? { site_url: site.trim() } : {}),
        ...(attachments.length ? { attachments } : {}),
        ...(brand ? { brand } : {}),
        ...(details ? { brief_details: details } : {}),
        ...(platforms.length ? { platforms } : {}),
        ...(language !== undefined ? { language } : {}),
        ...(duration !== undefined ? { duration_s: Number(duration) } : {}),
        ...(aspect !== undefined ? { aspect_ratio: aspect } : {}),
        ...(agent !== undefined ? { prefer_agent: agent } : {}),
        turns, // as in Studio: present (even []) so the planner leads with its questions
        quote: { mode: quote.mode, estimatedCredits: quote.estimatedCredits },
      };
      const res = await ctx.api("POST", `${STUDIO}/intake`, { body });
      const isPlan = typeof res?.id === "string" && res?.brief && typeof res.brief === "object";
      if (!isPlan && !(res?.ask && typeof res.ask === "object")) throw new Error("the server answered with neither a question nor a plan; nothing was spent, try again");
      if (ctx.jsonMode) return ctx.print(res);
      if (isPlan) printPlan(res);
      else printAsk(res);
    },
  },
  {
    name: "estimate",
    usage: "sdm studio estimate <agentId> [--inputs-file f.json] [--input k=v]... [--intake id] [--tier t]",
    summary: "Price a run (expected and maximum credits); holds nothing",
    help: `Prices a run without starting it or holding anything: the expected credits and the maximum (the hold).

Options:
${INPUT_HELP}`,
    allowed: ["inputs-file", "input", "intake", "tier"],
    async run(flags, ctx) {
      const agentId = id1(flags, "agentId", this.usage);
      const quote = await estimate(ctx, agentId, await briefFor(ctx, agentId, flags));
      if (ctx.jsonMode) return ctx.print(quote);
      console.log(`Expected: ${t(quote.credits)} credits   Maximum (hold): ${t(quote.hold_credits ?? quote.credits)} credits`);
      sayReadiness(ctx, quote);
    },
  },
  {
    name: "run",
    usage: "sdm studio run <agentId> [brief options] [--watch] [--yes --max-credits N]",
    summary: "Price, confirm and start a run",
    help: `Prices the run, shows the expected and maximum credits, asks y/N, then starts it with that maximum as
the agreed price (409 PRICE_CHANGED if the price rose meanwhile: nothing is bought). Each run is a new
purchase with a fresh Idempotency-Key. If it is refused with READINESS_REQUIRED, plan the brief first
(sdm studio plan) and run with --intake <id>.

Options:
${BRIEF_HELP}
  --watch                    Follow the run until it waits at a gate or ends (see sdm studio watch).
${SPEND_HELP}`,
    allowed: [...BRIEF_FLAGS, "watch", "yes", "max-credits"],
    async run(flags, ctx) {
      const agentId = id1(flags, "agentId", this.usage);
      const brief = await briefFor(ctx, agentId, flags);
      const quote = await estimate(ctx, agentId, brief);
      const max = credits(quote.hold_credits ?? quote.credits, "this run");
      sayReadiness(ctx, quote);
      const what = `Run ${agentId} (${brief.tier})${brief.intake_id ? ` from plan ${brief.intake_id}` : ""}`;
      if (!(await confirmSpend(ctx, flags, { what, expected: quote.credits, max }))) return notConfirmed(ctx);
      const run = await ctx.api("POST", `${STUDIO}/runs`, {
        body: { agent_id: agentId, ...brief, quoted_credits: max },
        headers: { "Idempotency-Key": purchaseKey() },
      });
      if (!flags.watch) {
        printRun(ctx, run);
        if (!ctx.jsonMode) console.log(`Follow: sdm studio watch ${t(run.id)}`);
        return 0;
      }
      if (ctx.jsonMode) console.log(JSON.stringify({ event: "run", data: run }));
      else console.log(`Started run ${t(run.id)}.`);
      return followExitCode(await followRun(ctx, run.id));
    },
  },
  {
    name: "runs",
    usage: "sdm studio runs [--limit N] [--cursor C]",
    summary: "List runs, newest first",
    help: "Lists the workspace's runs, newest first. --limit (default 20, max 50); --cursor from the previous page.",
    allowed: ["limit", "cursor"],
    async run(flags, ctx) {
      const res = await ctx.api("GET", `${STUDIO}/runs`, { query: { limit: valueOf(flags, "limit"), cursor: valueOf(flags, "cursor") } });
      if (ctx.jsonMode) return ctx.print(res);
      ctx.table(tableRows(res?.runs ?? [], ["id", "agent_id", "tier", "status", "stage"]));
      if (res?.next_cursor) console.log(`More: sdm studio runs --cursor ${t(res.next_cursor)}`);
    },
  },
  {
    name: "status",
    usage: "sdm studio status <runId>",
    summary: "Show one run: status, credits, gate, results",
    help: "Shows one run: its status, credits held and spent, the open gate with its decisions and prices, and its results (asset ids).",
    async run(flags, ctx) {
      printRun(ctx, await ctx.api("GET", runPath(id1(flags, "runId", this.usage))));
    },
  },
  {
    name: "watch",
    usage: "sdm studio watch <runId>",
    summary: "Follow a run until a gate or the end",
    help: `Follows the run's events and stops when it waits at a gate or ends. A stream that closes early is
reopened from the last event seen. --json prints each event as one JSON line.

Exit codes: 0 = waiting at a gate or completed, 1 = failed or cancelled.`,
    async run(flags, ctx) {
      return followExitCode(await followRun(ctx, id1(flags, "runId", this.usage)));
    },
  },
  {
    name: "gate",
    usage: "sdm studio gate <runId> [<action>] [--tier t] [--scenes s1,s2] [--yes [--max-credits N]]",
    summary: "Show or answer the open gate (asks first; priced decisions show their price)",
    help: `Without <action>, shows the open gate's decisions and their prices. With an action, answers it after a
y/N confirmation; a priced decision (approve with an upgrade --tier, retry, raise) shows its price first and
follows the paid-command rules. Gate decisions are creative checkpoints, not publish approvals.

Options:
  --tier <tier>          approve only: the upgrade tier (see the decisions list for its price).
  --scenes <s1,s2>       redo: the scenes to redo; retry: the failed scenes to retry.
  --notes <text>         Notes for the decision.
  --prompt <text>        edit_scene: the edited scene text.
  --scene <id> --model <m>  retry_with_model: the scene and the model. keep_clip: the scene alone.
  --language <lang>      Script gate: the language (approve or rewrite).
  --body-file <f.json>   More decision fields as JSON (e.g. script "edits", or a redo's changed descriptions
                         "prompts": {"scene_2": {"keyframe_prompt": "..."}}).
  --yes                  Skip the y/N prompt (a priced decision also needs --max-credits).
  --max-credits <N>      For a priced decision: the most it may hold.`,
    allowed: ["tier", "scenes", "notes", "prompt", "scene", "model", "language", "body-file", "yes", "max-credits"],
    async run(flags, ctx) {
      const runId = id1(flags, "runId", this.usage);
      const action = flags._[1];
      const run = await ctx.api("GET", runPath(runId));
      if (run.status !== "awaiting_approval" || !run.awaiting) {
        console.error(`Run ${t(runId)} is not waiting at a gate (status: ${t(run.status)}).`);
        return 1;
      }
      const awaiting = run.awaiting;
      if (!action) {
        if (ctx.jsonMode) ctx.print(awaiting);
        else printGate(ctx, runId, awaiting);
        return 0;
      }
      const tier = valueOf(flags, "tier");
      const decisions = Array.isArray(awaiting.decisions) ? awaiting.decisions : null;
      const match = decisions?.find((d) => d.action === action && (d.tier ?? undefined) === tier);
      if (decisions && !match) {
        const choices = decisions.map((d) => (d.tier ? `${d.action} --tier ${d.tier}` : d.action)).join(", ");
        throw new UsageError(`"${t(action)}"${tier ? ` with --tier ${t(tier)}` : ""} is not a decision of this gate. Choose one of: ${t(choices)}.`);
      }
      const bodyFile = valueOf(flags, "body-file");
      const fileFields = bodyFile ? readJsonObject(bodyFile, "--body-file") : {};
      for (const k of ["quoted_credits", "credits"]) {
        // A price only ever comes from the gate's own decisions, after the spend confirmation.
        if (k in fileFields) throw new UsageError(`--body-file cannot set "${k}": the price comes from the gate's decisions.`);
      }
      const body = { ...fileFields, action };
      if (tier) body.tier = tier;
      const scenes = valueOf(flags, "scenes");
      if (scenes !== undefined) {
        if (action === "redo") body.redo = listOf(scenes);
        else if (action === "retry") body.scenes = listOf(scenes);
        else throw new UsageError("--scenes belongs to redo or retry.");
      }
      for (const [flag, field] of [["notes", "notes"], ["prompt", "prompt"], ["scene", "scene_id"], ["model", "model"], ["language", "language"]]) {
        const v = valueOf(flags, flag);
        if (v !== undefined) body[field] = v;
      }
      const gate = t(awaiting.gate ?? "gate");
      let ok;
      if (match?.priced) {
        const price = credits(match.credits, `the ${action} decision`);
        const what = action === "raise" ? `Raise run ${runId}'s hold to ${price} credits` : `Gate "${gate}": ${action}${tier ? ` (${tier})` : ""}`;
        ok = await confirmSpend(ctx, flags, { what, max: price });
        if (action === "raise") body.credits = price; // the spend gate names the new total in its own field
        else body.quoted_credits = price;
      } else {
        ok = await confirmAction(ctx, flags, `Decide "${t(action)}" at the "${gate}" gate of run ${t(runId)}? [y/N]: `);
      }
      if (!ok) return notConfirmed(ctx);
      printRun(ctx, await ctx.api("POST", `${runPath(runId)}/gate`, { body }));
    },
  },
  {
    name: "cancel",
    usage: "sdm studio cancel <runId> [--yes]",
    summary: "Cancel a run or an image/video generation (asks first, saying what cancelling charges)",
    help: `Cancels a run after a y/N confirmation (--yes without a terminal). It first says what cancelling charges now:
the work done so far, at most the hold. The rest of the hold is released. An image or video generation's id (from
sdm studio generate) cancels that generation; nothing is charged before the model starts.`,
    allowed: ["yes"],
    async run(flags, ctx) {
      // ENG-653: a generation's id (sr_….v2) names its run
      const runId = id1(flags, "runId", this.usage).replace(/\.v[1-4]$/, "");
      const run = await ctx.api("GET", runPath(runId));
      const c = run.credits ?? {};
      sayFor(ctx)(cancelNotice(runId, run.status, c));
      if (!(await confirmAction(ctx, flags, `Cancel run ${t(runId)}? [y/N]: `))) return notConfirmed(ctx);
      printRun(ctx, await ctx.api("POST", `${runPath(runId)}/cancel`, { body: {} }));
    },
  },
  {
    name: "retry",
    usage: "sdm studio retry <runId> [--yes --max-credits N]",
    summary: "Quote, confirm and retry a failed run",
    help: `Gets the retry's price (at most), confirms it, and retries. If the quote rolls into a new 5-minute window
meanwhile, it resubmits once, only when the new price is not above what you confirmed.

Options:
${SPEND_HELP}`,
    allowed: ["yes", "max-credits"],
    async run(flags, ctx) {
      const runId = id1(flags, "runId", this.usage);
      const quote = await ctx.api("POST", `${runPath(runId)}/retry/quote`, { body: {} });
      const max = credits(quote.total_credits, "the retry");
      if (quote.payment_notice) sayFor(ctx)(t(quote.payment_notice));
      if (!(await confirmSpend(ctx, flags, { what: `Retry run ${runId}`, max }))) return notConfirmed(ctx);
      let res;
      try {
        res = await ctx.api("POST", `${runPath(runId)}/retry`, { body: { quote_id: quote.quote_id, quoted_credits: max } });
      } catch (err) {
        if (!(err instanceof ApiError) || err.status !== 409 || err.body?.code !== "RETRY_QUOTE_CHANGED") throw err;
        const next = err.body.retry_quote;
        const nextId = next?.quote_id ?? next?.id; // v1 sends quote_id; the browser's shape is id
        if (typeof nextId !== "string" || !Number.isSafeInteger(next.total_credits)) {
          console.error("API error 409: the retry quote changed, and the server sent no usable new quote. Nothing was bought; run sdm studio retry again.");
          return 1;
        }
        if (next.total_credits > max) {
          console.error(`API error 409: the retry price is now ${t(next.total_credits)} credits, above the ${max} you confirmed. Nothing was bought; run sdm studio retry again to confirm it.`);
          return 1;
        }
        sayFor(ctx)(`The retry quote moved to a new window at ${next.total_credits} credits (not above what you confirmed); resubmitting once.`);
        res = await ctx.api("POST", `${runPath(runId)}/retry`, { body: { quote_id: nextId, quoted_credits: next.total_credits } });
      }
      printRun(ctx, res);
    },
  },
  {
    name: "edit",
    usage: 'sdm studio edit <runId> "<what to change>" [--scene id] | --action <a> [--scene id] [--payload-file f.json]',
    summary: "Plan an edit of a finished video, price it, confirm, apply",
    help: `Asks the planner for edits to a finished single-video run, shows them with each one's price, confirms the
total, then applies them one after another (each waits for the previous one to finish). Or give one clip edit
directly with --action (regenerate_clip, re_voice, retime, drop_scene, …) and its --payload-file.

Options:
  --scene <id>           The scene the edit is about.
  --action <action>      A clip edit action, instead of the text.
  --payload-file <f.json>  The clip edit's payload (with --action).
${SPEND_HELP}`,
    allowed: ["scene", "action", "payload-file", "yes", "max-credits"],
    async run(flags, ctx) {
      const runId = id1(flags, "runId", this.usage);
      const text = flags._[1];
      const action = valueOf(flags, "action");
      const scene = valueOf(flags, "scene");
      const say = sayFor(ctx);
      let edits;
      if (action) {
        if (text) throw new UsageError("Give either the text of the change or --action, not both.");
        const payloadFile = valueOf(flags, "payload-file");
        edits = [{ action, ...(scene ? { scene_id: scene } : {}), ...(payloadFile ? { payload: { ...readJsonObject(payloadFile, "--payload-file") } } : {}) }];
      } else {
        if (!text) throw new UsageError(`Missing the change to make. Usage: ${this.usage}`);
        if (flags["payload-file"] !== undefined) throw new UsageError("--payload-file goes with --action.");
        const plan = await ctx.api("POST", `${runPath(runId)}/edits/plan`, { body: { text, ...(scene ? { scene_id: scene } : {}) } });
        if (plan?.kind === "ask") {
          if (ctx.jsonMode) ctx.print(plan);
          else {
            console.log(`The planner asks: ${t(plan.question)}`);
            for (const o of plan.options ?? []) console.log(`  - ${t(typeof o === "object" ? JSON.stringify(o) : o)}`);
            console.log("Nothing was changed. Run sdm studio edit again with the answer in the text.");
          }
          return 0;
        }
        const steps = Array.isArray(plan?.steps) ? plan.steps : [];
        if (!steps.length) {
          say("The planner proposed no edits; nothing was changed.");
          return 0;
        }
        for (const w of plan.warnings ?? []) say(`Warning: ${t(typeof w === "object" ? JSON.stringify(w) : w)}`);
        edits = steps.map((s) => ({ action: s.action, ...(s.scene_id ? { scene_id: s.scene_id } : {}), ...(s.payload ? { payload: s.payload } : {}), summary: s.summary }));
      }
      const quotes = [];
      for (const { summary: _summary, ...edit } of edits) {
        quotes.push(await ctx.api("POST", `${runPath(runId)}/edits/quote`, { body: edit }));
      }
      let expected = 0;
      let max = 0;
      edits.forEach((e, i) => {
        const q = quotes[i];
        const hold = credits(q.hold_credits, `edit ${i + 1}`);
        expected += Number.isSafeInteger(q.credits) ? q.credits : hold;
        max += hold;
        say(`${i + 1}. ${t(e.action)}${e.scene_id ? ` (scene ${t(e.scene_id)})` : ""}${e.summary ? `: ${t(e.summary)}` : ""} — expected ${t(q.credits)}, at most ${hold} credits`);
        for (const w of q.warnings ?? []) say(`   warning: ${t(typeof w === "object" ? JSON.stringify(w) : w)}`);
      });
      const what = edits.length > 1 ? `${edits.length} edits to run ${runId}` : `Edit run ${runId}`;
      if (!(await confirmSpend(ctx, flags, { what, expected, max }))) return notConfirmed(ctx);
      let res;
      for (let i = 0; i < edits.length; i++) {
        const { summary: _summary, ...edit } = edits[i];
        if (i > 0) {
          say(`Waiting for edit ${i} to finish…`);
          const { outcome } = await followRun(ctx, runId, { quiet: true });
          if (outcome !== "completed") {
            console.error(`Run ${t(runId)} ended as ${t(outcome)} after edit ${i}; the other ${edits.length - i} edit(s) were not applied or bought.`);
            return 1;
          }
        }
        res = await ctx.api("POST", `${runPath(runId)}/edits`, { body: { ...edit, quoted_credits: quotes[i].hold_credits } });
        say(`Edit ${i + 1}/${edits.length} started (${t(edit.action)}).`);
      }
      printRun(ctx, res);
      if (!ctx.jsonMode) console.log(`Follow: sdm studio watch ${t(runId)}`);
    },
  },
  {
    name: "render",
    usage: "sdm studio render <runId> [--width W --height H --aspect R]",
    summary: "Export the finished video again (free)",
    help: "Renders the run's timeline again (free). Optionally at another format: --width, --height and --aspect (9:16, 16:9, 1:1, 4:5) together.",
    allowed: ["width", "height", "aspect"],
    async run(flags, ctx) {
      const runId = id1(flags, "runId", this.usage);
      const [w, h, aspect] = ["width", "height", "aspect"].map((f) => valueOf(flags, f));
      let body = {};
      if (w !== undefined || h !== undefined || aspect !== undefined) {
        if (!/^\d+$/.test(w ?? "") || !/^\d+$/.test(h ?? "") || !aspect) throw new UsageError("--width, --height (whole numbers) and --aspect go together.");
        body = { format: { width: Number(w), height: Number(h), aspect_ratio: aspect } };
      }
      printRun(ctx, await ctx.api("POST", `${runPath(runId)}/render`, { body }));
    },
  },
  {
    name: "dub",
    usage: "sdm studio dub <runId> --lang es,fr [--voice v] [--steer text] [--yes --max-credits N]",
    summary: "Price, confirm and dub a finished video into languages",
    help: `Prices a dub of the finished video into the languages (localization_dub estimate), confirms, and starts
it as a new purchase with a fresh Idempotency-Key.

Options:
  --lang <l1,l2>         The languages (BCP-47 tags or names), at most 50.
  --voice <id>           A catalog voice.
  --steer <text>         Direction for the dub.
${SPEND_HELP}`,
    allowed: ["lang", "voice", "steer", "yes", "max-credits"],
    async run(flags, ctx) {
      const runId = id1(flags, "runId", this.usage);
      const languages = listOf(valueOf(flags, "lang") ?? "");
      if (!languages.length) throw new UsageError(`--lang is required. Usage: ${this.usage}`);
      const quote = await ctx.api("POST", `${STUDIO}/agents/localization_dub/estimate`, {
        body: { tier: "standard", source_run_id: runId, inputs: { languages } },
      });
      const max = credits(quote.hold_credits ?? quote.credits, "the dub");
      sayReadiness(ctx, quote);
      if (!(await confirmSpend(ctx, flags, { what: `Dub run ${runId} into ${languages.join(", ")}`, expected: quote.credits, max }))) return notConfirmed(ctx);
      const [voice, steer] = [valueOf(flags, "voice"), valueOf(flags, "steer")];
      const res = await ctx.api("POST", `${runPath(runId)}/dubs`, {
        body: { languages, ...(voice ? { voice } : {}), ...(steer ? { steer } : {}), quoted_credits: max },
        headers: { "Idempotency-Key": purchaseKey() },
      });
      printRun(ctx, res);
    },
  },
  {
    name: "download",
    usage: "sdm studio download <runId|assetId> [--out dir] [--all]",
    summary: "Download a run's final video (or every output), or one asset",
    help: `Downloads the bytes through the app to <out>/<assetId>.<ext> (default: the current directory). For a
run id (sr_…): the final video, and with --all every output too. For an asset id: that asset. No storage
URL is ever fetched or printed.`,
    allowed: ["out", "all"],
    boolean: ["all"],
    async run(flags, ctx) {
      const id = id1(flags, "runId|assetId", this.usage);
      const out = valueOf(flags, "out") ?? ".";
      let ids = [id];
      if (id.startsWith("sr_")) {
        const run = await ctx.api("GET", runPath(id));
        const final = typeof run.final?.asset_id === "string" ? [run.final.asset_id] : [];
        const outputs = flags.all && Array.isArray(run.outputs?.items) ? run.outputs.items.map((i) => i?.asset_ref).filter((r) => typeof r === "string") : [];
        ids = [...new Set([...final, ...outputs])];
        if (!ids.length) {
          console.error(`Run ${t(id)} has no ${flags.all ? "results" : "final video"} to download yet (status: ${t(run.status)}).${flags.all ? "" : " Try --all for its other outputs."}`);
          return 1;
        }
      }
      const files = [];
      for (const assetId of ids) {
        const f = await downloadAsset(ctx, assetId, out);
        files.push(f);
        if (!ctx.jsonMode) console.log(`Saved ${t(f.path)} (${f.bytes} bytes)`);
      }
      if (ctx.jsonMode) ctx.print({ files });
    },
  },
  {
    name: "upload",
    usage: "sdm studio upload <file> [--person yes|no] [--rights-confirmed] [--wait S]",
    summary: "Upload a photo, video or sound for AI Studio (free)",
    help: `Uploads one file to the workspace library, for an agent's inputs (a product photo, a presenter, a
video to dub, a voice or music track). Prints its asset id. Free.

The type is read from the file's bytes: an image (JPEG, PNG, WebP, GIF; up to 20 MB), a video (MP4,
MOV, WebM; up to 300 MB) or a sound (MP3, M4A, WAV; up to 40 MB). Nothing else is sent.

You state that you own the file or are licensed to use it; it is recorded with this key. For an image
or a video you also say whether it shows a real person. A key never records a person's consent to use
their likeness or their own video: give that in AI Studio, which the result tells you when it is needed.

Options:
  --person yes|no            Images and videos: does it show a real person? Asked on a terminal.
  --rights-confirmed         You own the file or are licensed to use it. Asked on a terminal; without
                              one this flag is required.
  --wait <seconds>           How long to wait while a video or sound is processed (default 30; 0: not).`,
    allowed: ["person", "rights-confirmed", "wait"],
    boolean: ["rights-confirmed"],
    async run(flags, ctx) {
      const filePath = id1(flags, "file", this.usage);
      const person = valueOf(flags, "person");
      if (person !== undefined && !/^(yes|no)$/i.test(person)) throw new UsageError("--person takes yes or no.");
      const wait = valueOf(flags, "wait");
      const waitS = wait === undefined ? 30 : Number(wait);
      if (!Number.isInteger(waitS) || waitS < 0 || waitS > 600) throw new UsageError("--wait takes whole seconds from 0 to 600.");
      const opened = await openUpload(filePath); // every local check, before any request
      try {
        const visual = opened.type.kind !== "audio";
        if (!visual && person !== undefined) throw new UsageError("--person is only for an image or a video; leave it out for a sound.");
        const ask = (q) => prompt(q, { output: ctx.jsonMode ? process.stderr : process.stdout });
        if (!flags["rights-confirmed"]) {
          if (!process.stdin.isTTY) {
            throw new UsageError("Pass --rights-confirmed to state that you own this file or are licensed to use it (no terminal to ask on).");
          }
          if (!/^y(es)?$/i.test(await ask(`Do you own ${t(opened.name)}, or are you licensed to use it? [y/N] `))) {
            console.error("Not uploaded: only a file you own or are licensed to use can be uploaded.");
            return 1;
          }
        }
        let containsPerson;
        if (visual) {
          let answer = person;
          if (answer === undefined) {
            if (!process.stdin.isTTY) throw new UsageError(`--person yes|no is required for ${opened.type.kind === "image" ? "an image" : "a video"}.`);
            answer = await ask("Does it show a real person? [y/n] ");
            if (!/^(y(es)?|no?)$/i.test(answer.trim())) throw new UsageError("Answer y or n. Nothing was sent.");
          }
          containsPerson = /^y/i.test(answer.trim());
        }
        const view = await uploadOpened(ctx, opened, { containsPerson, waitS });
        if (ctx.jsonMode) {
          ctx.print(view);
        } else {
          printAsset(view, `Uploaded ${t(opened.name)}: ${t(view.id)}`);
        }
        return view.status === "failed" ? 1 : 0;
      } catch (err) {
        if (!(err instanceof UploadError)) throw err;
        console.error(err.message);
        return 1;
      } finally {
        await opened.file.close().catch(() => undefined);
      }
    },
  },
  {
    name: "asset",
    usage: "sdm studio asset <assetId> [--wait S]",
    summary: "Show an uploaded or made asset: its status and what is left to confirm",
    help: `Shows one library asset without its bytes: its type, size, status (processing, ready or failed) and
what you still confirm in AI Studio before a use that needs it. --wait <seconds> waits while it is
processing (default 0). Download its bytes with sdm studio download <assetId>.`,
    allowed: ["wait"],
    async run(flags, ctx) {
      const id = id1(flags, "assetId", this.usage);
      const waitS = Number(valueOf(flags, "wait") ?? 0);
      if (!Number.isInteger(waitS) || waitS < 0 || waitS > 600) throw new UsageError("--wait takes whole seconds from 0 to 600.");
      const view = await assetView(ctx, id, { waitS });
      if (ctx.jsonMode) return ctx.print(view);
      printAsset(view, t(view.id));
      return view.status === "failed" ? 1 : 0;
    },
  },
  {
    name: "timeline",
    usage: "sdm studio timeline <runId>",
    summary: "Show a finished run's timeline (media as asset ids)",
    help: "Shows a run's timeline: its scenes, voice and music in order, with each medium as an asset id (download it with sdm studio download <assetId>). Read only.",
    async run(flags, ctx) {
      ctx.print(await ctx.api("GET", `${runPath(id1(flags, "runId", this.usage))}/timeline`));
    },
  },
  {
    name: "dubs",
    usage: "sdm studio dubs <runId>",
    summary: "List a run's dubs into other languages",
    help: "Lists the dubs made from a run, one per language, with their status and run ids. Make one with sdm studio dub <runId> --lang <code>.",
    async run(flags, ctx) {
      const res = await ctx.api("GET", `${runPath(id1(flags, "runId", this.usage))}/dubs`);
      if (ctx.jsonMode) return ctx.print(res);
      const rows = Array.isArray(res) ? res : (res?.dubs ?? []);
      ctx.table(tableRows(rows, ["language", "status", "run_id", "id"]));
    },
  },
  {
    name: "draft",
    usage: "sdm studio draft <runId> --text <post text> --channel <id> [--channel <id>]... [--title t]",
    summary: "Make draft posts from a finished run (never publishes)",
    help: `Turns a finished run's result into DRAFT posts for the channels (connection ids or platforms; see
sdm connections). Nothing is published: submit each item (sdm submit <itemId>), then approve it with a
separate approve-only key (sdm approve <itemId>). Needs the "draft" scope.`,
    allowed: ["text", "channel", "title"],
    repeatable: ["channel"],
    async run(flags, ctx) {
      const runId = id1(flags, "runId", this.usage);
      const text = valueOf(flags, "text");
      if (!text?.trim()) throw new UsageError(`--text is required. Usage: ${this.usage}`);
      const channels = (flags.channel ?? []).map((c) => {
        if (typeof c !== "string" || !c.trim()) throw new UsageError("--channel requires a value.");
        return c.trim();
      });
      if (!channels.length) throw new UsageError(`At least one --channel is required. Usage: ${this.usage}`);
      const title = valueOf(flags, "title");
      const res = await ctx.api("POST", `${runPath(runId)}/drafts`, { body: { ...(title ? { title } : {}), text, channels } });
      if (ctx.jsonMode) return ctx.print(res);
      const items = Array.isArray(res?.items) ? res.items : Array.isArray(res?.project?.items) ? res.project.items : [];
      if (items.length) console.log(`Draft items: ${items.map((i) => t(i?.id ?? i)).join(", ")}`);
      else console.log(`Draft pack ${t(res?.project?.id ?? res?.id ?? "")} with ${t(res?.itemCount ?? "?")} item(s); list the item ids with: sdm status ${t(res?.project?.id ?? res?.id ?? "<packId>")}`);
      console.log("Nothing is published. Next: sdm submit <itemId>, then sdm approve <itemId> with an approve-only key.");
    },
  },
  {
    name: "generate",
    usage: "sdm studio generate <image|video|voice|music> --prompt <text> [--model id] [--yes --max-credits N]",
    summary: "Price, confirm and make one image, clip, voice line or music",
    help: `Image & Video: prices one output (generations/quote), confirms, and generates it as a new purchase with a
fresh Idempotency-Key. Without --model, the featured model of that kind (sdm studio options) is used.
Lip sync is not available here yet.

Options:
  --prompt <text>        What to make (for voice: the line to say).
  --model <id>           A model id from sdm studio options.
  --aspect <ratio>       e.g. 9:16, 16:9, 1:1.
  --duration <seconds>   Clip or music length.
  --resolution <r>       e.g. 720p, 1080p (models that offer it).
  --body-file <f.json>   More generation fields as JSON (camelCase, e.g. refAssetIds, brandId).
${SPEND_HELP}`,
    allowed: ["prompt", "model", "aspect", "duration", "resolution", "body-file", "yes", "max-credits"],
    async run(flags, ctx) {
      const kind = flags._[0];
      if (!["image", "video", "voice", "music"].includes(kind)) throw new UsageError(`Choose image, video, voice or music. Usage: ${this.usage}`);
      const bodyFile = valueOf(flags, "body-file");
      const extra = bodyFile ? readJsonObject(bodyFile, "--body-file") : {};
      for (const k of ["sourceVideoId", "videoConsent", "quotedCredits", "modelId"]) {
        if (k in extra) throw new UsageError(`--body-file cannot set "${k}"${k === "sourceVideoId" || k === "videoConsent" ? " (lip sync stays in the browser for now)" : ""}.`);
      }
      const prompt = valueOf(flags, "prompt");
      const duration = valueOf(flags, "duration");
      if (duration !== undefined && !/^\d+$/.test(duration)) throw new UsageError("--duration needs whole seconds.");
      let modelId = valueOf(flags, "model");
      if (!modelId) {
        const models = (await ctx.api("GET", `${STUDIO}/options`))?.models ?? [];
        const ofKind = models.filter((m) => m?.kind === kind && !m.lipsync);
        modelId = (ofKind.find((m) => m.featured) ?? ofKind[0])?.id;
        if (!modelId) throw new UsageError(`No ${kind} model is available; see sdm studio options.`);
      }
      if (extra.params !== undefined && (typeof extra.params !== "object" || extra.params === null || Array.isArray(extra.params))) {
        throw new UsageError('--body-file "params" must be a JSON object.');
      }
      const params = { ...extra.params };
      if (valueOf(flags, "aspect")) params.aspect = flags.aspect;
      if (duration !== undefined) params.durationSec = Number(duration);
      if (valueOf(flags, "resolution")) params.resolution = flags.resolution;
      const body = { ...extra, modelId, ...(prompt !== undefined ? { prompt } : {}), params };
      const quote = await ctx.api("POST", `${STUDIO}/generations/quote`, { body: { ...body, count: 1 } });
      const max = credits(quote.credits, "this generation");
      if (!(await confirmSpend(ctx, flags, { what: `Generate one ${kind} with ${modelId}`, max }))) return notConfirmed(ctx);
      const res = await ctx.api("POST", `${STUDIO}/generations`, { body: { ...body, quotedCredits: max }, headers: { "Idempotency-Key": purchaseKey() } });
      if (ctx.jsonMode) return ctx.print(res);
      console.log(`Generation ${t(res?.id)}: ${t(res?.status ?? "started")}. Check: sdm studio generation ${t(res?.id)}`);
    },
  },
  {
    name: "generations",
    usage: "sdm studio generations [--limit N]",
    summary: "List Image & Video generations",
    help: "Lists the workspace's Image & Video generations, newest first (--limit; no cursor).",
    allowed: ["limit"],
    async run(flags, ctx) {
      const res = await ctx.api("GET", `${STUDIO}/generations`, { query: { limit: valueOf(flags, "limit") } });
      if (ctx.jsonMode) return ctx.print(res);
      const rows = Array.isArray(res) ? res : (res?.generations ?? []);
      ctx.table(tableRows(rows, ["id", "kind", "status", "modelId", "credits"]));
    },
  },
  {
    name: "generation",
    usage: "sdm studio generation <id>",
    summary: "Show one generation and its outputs (asset ids)",
    help: "Shows one Image & Video generation: its status and its outputs as asset ids (download with sdm studio download <assetId>).",
    async run(flags, ctx) {
      ctx.print(await ctx.api("GET", `${STUDIO}/generations/${encodeIdSegment(id1(flags, "id", this.usage))}`));
    },
  },
];

/** An asset's view in words: what it is, its state, and what the person still confirms in AI Studio. */
function printAsset(view, title) {
  const size = typeof view.sizeBytes === "number" ? `, ${(view.sizeBytes / 1024 / 1024).toFixed(1)} MB` : "";
  const length = typeof view.seconds === "number" ? `, ${view.seconds.toFixed(1)} s` : "";
  console.log(`${title} (${t(view.kind ?? "file")}${size}${length}, ${t(view.status ?? "unknown")})`);
  if (view.status === "processing") console.log(`Still processing. Check again with: sdm studio asset ${t(view.id)} --wait 60`);
  if (view.status === "failed") console.error("The server could not use this file. Try another one.");
  const confirm = Array.isArray(view.confirmInStudio) ? view.confirmInStudio : [];
  for (const c of confirm) console.log(`Confirm in AI Studio before using it that way: ${t(c?.text ?? c?.code ?? "")}`);
  if (view.status === "ready") console.log(`Pass ${t(view.id)} where an agent's inputs ask for this file (see sdm studio agent <id>).`);
}

const COL = 56;
const GROUP_HELP = `Usage: sdm studio <command> [options]

AI Studio over your API key (beta). Make videos, images, voice and music with the same credits, caps,
consent and approval rules as the Studio screens.

Commands:
${SUBCOMMANDS.map((s) => {
  const left = `  ${s.usage}`;
  return left.length + 2 > COL ? `${left}\n${" ".repeat(COL)}${s.summary}` : left.padEnd(COL) + s.summary;
}).join("\n")}

Access: the API key needs the opt-in "studio" scope (create a new key with "AI Studio" ticked in
Studio > Developers; such a key can never approve posts), and the workspace must be in the AI Studio beta.
Each key has its own daily credit cap, on top of the workspace's.

Planning: some workspaces need a planned brief before any price or run (READINESS_REQUIRED). sdm studio
plan is free and starts nothing; run the plan with sdm studio run <agent> --intake <id>.

Spending: run, retry, edit, dub, generate and priced gate decisions quote first, show the expected and
the maximum credits, and ask y/N. Without a terminal they refuse unless you pass BOTH --yes and
--max-credits N, and they refuse when the maximum is above N. Each new purchase uses a fresh
Idempotency-Key. Cancel and gate decisions ask too.

AI Studio never publishes: sdm studio draft makes DRAFT posts, which still need sdm submit and an
approval with a separate approve-only key (sdm approve).

"sdm studio <command> --help" shows one command's options.`;

const findSub = (name) => SUBCOMMANDS.find((s) => s.name === name);

export const studio = {
  name: "studio",
  summary: "AI Studio (beta): agents, runs, gates, edits, dubs, downloads, drafts",
  usage: "sdm studio <command> [options]",
  help: GROUP_HELP,
  /** ASOS-990.1: listed so the capability catalog's completeness test can see every subcommand. */
  subcommands: SUBCOMMANDS,
  /** `sdm studio <command> --help` shows that command's help; `sdm studio --help` the group's. */
  helpFor(args) {
    const sub = findSub(args[0]);
    return sub ? `Usage: ${sub.usage}\n\n${sub.help}` : GROUP_HELP;
  },
  async run(args, ctx) {
    const [name, ...rest] = args;
    if (!name) {
      console.log(GROUP_HELP);
      return 0;
    }
    const sub = findSub(name);
    if (!sub) {
      // Never echo a `--flag=value` token whole: it may carry a secret (see lib/flags.js).
      const shown = name.startsWith("-") ? `flag ${name.split("=", 1)[0]}` : `command ${name}`;
      throw new UsageError(`Unknown studio ${t(shown)} (see sdm studio --help).`);
    }
    const flags = parseFlags(rest, { allowed: sub.allowed ?? [], repeatable: [...(sub.repeatable ?? []), "input", "target"], boolean: [...(sub.boolean ?? []), "yes", "watch"] });
    maxCreditsOf(flags); // a malformed --max-credits is refused before any quote is asked for
    try {
      return (await sub.run(flags, ctx)) ?? 0;
    } catch (err) {
      const hint = studioErrorHint(err);
      if (!hint) throw err;
      console.error(hint);
      return 1;
    }
  },
};
