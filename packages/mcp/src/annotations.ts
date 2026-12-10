/**
 * ASOS-936.7: every tool's title and behaviour hints, as the Claude connectors directory and the ChatGPT apps directory
 * ask for them (MCP `Tool.title` and `Tool.annotations`). createSdmServer (./server.ts) adds them to tools/list, so the
 * installed `sdm-mcp` (stdio) and the hosted /mcp (HTTP) carry the same ones. A client uses the hints to decide when to
 * ask the person before a call, so every hint is set on every tool, never left to the spec's defaults:
 *
 *   readOnlyHint     — the call changes nothing.
 *   destructiveHint  — the call does something the person cannot take back: publishes, deletes, approves or rejects,
 *                      spends credits (AI text, Studio runs, edits, dubs and generations, paid gate decisions) or sends
 *                      workspace data to another address. Every tool that asks for `confirmed_by_user` is one.
 *   idempotentHint   — calling it again with the same arguments changes nothing more.
 *   openWorldHint    — it reaches outside the person's SDM workspace: posts to a social network, reads a web page, a
 *                      feed or a link, or sends workspace data to another address.
 *
 * The hints only tell a client what to expect. The rules stay in the tools and the server: `confirmed_by_user` (and the
 * content fingerprint for approve/reject) is still required, and the server still refuses to publish an unapproved item.
 *
 * This file imports only types, so the source tests can load it as it is.
 */
import type { ToolName } from "./tools.js";
import type { StudioTool } from "./studio.js";

export interface ToolAnnotations {
  title: string;
  readOnlyHint: boolean;
  destructiveHint: boolean;
  idempotentHint: boolean;
  openWorldHint: boolean;
}

interface Extra {
  idempotent?: boolean;
  openWorld?: boolean;
}

/** Changes nothing. */
function read(title: string, extra: Extra = {}): ToolAnnotations {
  return { title, readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: extra.openWorld ?? false };
}

/** Adds or changes something the person can change back, and spends nothing. */
function write(title: string, extra: Extra = {}): ToolAnnotations {
  return { title, readOnlyHint: false, destructiveHint: false, idempotentHint: extra.idempotent ?? false, openWorldHint: extra.openWorld ?? false };
}

/** Publishes, deletes, approves or rejects, or spends credits. */
function destructive(title: string, extra: Extra = {}): ToolAnnotations {
  return { title, readOnlyHint: false, destructiveHint: true, idempotentHint: extra.idempotent ?? false, openWorldHint: extra.openWorld ?? false };
}

export type AnyToolName = ToolName | StudioTool["name"];

/** Keyed by every tool name: a new tool without a row here does not compile. */
export const TOOL_ANNOTATIONS: { readonly [K in AnyToolName]: ToolAnnotations } = {
  // Brand, packs and items
  list_voices: read("List brand voices"),
  // Charged as AI text for a link, feed or text source, and it reads the link or feed.
  create_pack: destructive("Create a content pack", { openWorld: true }),
  get_pack: read("Get a content pack"),
  list_packs: read("List content packs"),
  get_item: read("Get a post"),
  list_connections: read("List connected channels"),
  get_credit_history: read("Get credit history"),
  // Posts to a social network: what is published cannot be taken back.
  publish_item: destructive("Publish or schedule a post", { openWorld: true }),
  submit_for_review: write("Submit a post for approval"),
  list_pending_reviews: read("List posts awaiting approval"),
  get_approval_history: read("Get a post's approval history"),
  approve_item: destructive("Approve a post"),
  reject_item: destructive("Reject a post"),
  get_insights: read("Get performance insights"),
  // AI scoring is charged as AI text.
  score_item: destructive("Score a post with AI"),
  get_item_score: read("Get a post's AI score"),
  get_item_metrics: read("Get a post's metrics"),
  search: read("Search packs and posts"),
  // Workspaces
  list_workspaces: read("List workspaces"),
  // The API cannot delete a workspace, and the plan limits how many a person owns.
  create_workspace: destructive("Create a workspace"),
  rename_workspace: write("Rename a workspace", { idempotent: true }),
  delete_item: destructive("Delete a post", { idempotent: true }),
  duplicate_item: write("Duplicate a post"),
  // Replaces the draft's text, charged as AI text.
  regenerate_item: destructive("Rewrite a draft with AI"),
  list_slots: read("List suggested publish times"),
  // Webhooks, feeds and goals
  list_webhooks: read("List webhooks"),
  // Sends the workspace's events to an outside address, and what was sent cannot be called back.
  create_webhook: destructive("Add a webhook", { openWorld: true }),
  delete_webhook: destructive("Delete a webhook", { idempotent: true }),
  list_rss_watches: read("List watched RSS feeds"),
  // Reads the feed; with auto_create on, each new entry becomes a pack charged in credits with no further call.
  create_rss_watch: destructive("Watch an RSS feed", { openWorld: true }),
  delete_rss_watch: destructive("Stop watching an RSS feed", { idempotent: true }),
  list_goals: read("List performance goals"),
  create_goal: write("Set a performance goal"),
  // ASOS-990.1: product news and the catalog. whats_new records which news this person has seen (their own UI state,
  // never workspace data), so a second call returns nothing new. That record is a change a person can see (Studio's
  // unread dot clears), so it is a write, not read-only (ASOS-995, OpenAI's scan); calling it again changes nothing more.
  whats_new: write("What's new in SDM", { idempotent: true }),
  list_capabilities: read("List what SDM can do"),

  // AI Studio
  studio_list_agents: read("List AI Studio agents"),
  studio_get_agent: read("Get an AI Studio agent"),
  studio_list_options: read("List AI Studio models, voices and formats"),
  studio_get_balance: read("Get the credit balance"),
  // Planning can be charged as AI text.
  studio_plan_brief: destructive("Plan a video brief"),
  studio_start_run: destructive("Start an AI Studio run"),
  studio_list_runs: read("List AI Studio runs"),
  studio_get_run: read("Get an AI Studio run"),
  // Approving a gate starts paid work; a redo or a raise spends more.
  studio_decide_gate: destructive("Decide at a run's checkpoint"),
  // A cancel keeps what was spent and cannot be undone.
  studio_cancel_run: destructive("Cancel an AI Studio run"),
  studio_retry_run: destructive("Retry a failed run"),
  // Free and changes nothing: it only plans the edits.
  studio_plan_edit: read("Plan edits to a video"),
  studio_edit_run: destructive("Edit a finished video"),
  // Free; the earlier final stays in the run's versions.
  studio_render: write("Export a video again"),
  studio_dub_run: destructive("Dub a video into other languages"),
  studio_create_draft: write("Make draft posts from a run"),
  studio_generate: destructive("Generate an image, clip, voice or music"),
  studio_list_generations: read("List generated media"),
  studio_get_generation: read("Get generated media"),
  // Saves a file into the local download folder (stdio). Over HTTP it only gives a link: see HTTP_TOOL_ANNOTATIONS.
  studio_download_asset: write("Download a media file", { idempotent: true }),
  studio_view_asset: read("View an image"),
  // Free; reads a file from the person's upload folder (stdio) or from a link they give (HTTP).
  studio_upload: write("Upload a file to AI Studio"),
  studio_get_asset: read("Get a media file's details"),
  studio_get_timeline: read("Get a video's timeline"),
  studio_list_dubs: read("List a video's dubs"),
};

/** The hosted server's two file tools (HTTP_STUDIO_TOOLS) behave differently: no local folder, links instead. */
export const HTTP_TOOL_ANNOTATIONS: { readonly [K in AnyToolName]?: ToolAnnotations } = {
  studio_download_asset: read("Get a media file's link"),
  studio_upload: write("Upload a file to AI Studio from a link", { openWorld: true }),
};

/** `tools` as tools/list shows them: each with its title (`title` and `annotations.title`) and hints. */
export function annotateTools<T extends { name: string }>(
  tools: readonly T[],
  hosted: boolean,
): Array<T & { title: string; annotations: ToolAnnotations }> {
  return tools.map((t) => {
    const name = t.name as AnyToolName;
    const a = (hosted ? HTTP_TOOL_ANNOTATIONS[name] : undefined) ?? TOOL_ANNOTATIONS[name];
    if (!a) throw new Error(`MCP tool ${t.name} has no title or annotations (packages/mcp/src/annotations.ts)`);
    return { ...t, title: a.title, annotations: { ...a } };
  });
}
