// ASOS-936.7: every tool has a title and explicit hints; the over-HTTP journey is app/e2e/journeys/mcp-tool-annotations.spec.ts.
import test from "node:test";
import assert from "node:assert/strict";
import { TOOL_ANNOTATIONS, HTTP_TOOL_ANNOTATIONS, annotateTools } from "../src/annotations.ts";
import { TOOLS } from "../src/tools.ts";
import { STUDIO_TOOLS, HTTP_STUDIO_TOOLS } from "../src/studio.ts";

const HINTS = ["readOnlyHint", "destructiveHint", "idempotentHint", "openWorldHint"] as const;

for (const hosted of [false, true]) {
  const tools = annotateTools([...TOOLS, ...(hosted ? HTTP_STUDIO_TOOLS : STUDIO_TOOLS)], hosted);
  const where = hosted ? "hosted" : "stdio";

  test(`${where}: every tool has a title and all four hints, set explicitly`, () => {
    assert.equal(tools.length, 60);
    for (const t of tools) {
      assert.ok(t.title.length > 3 && t.title.length <= 60, `${t.name} title`);
      assert.equal(t.annotations.title, t.title);
      for (const h of HINTS) assert.equal(typeof t.annotations[h], "boolean", `${t.name}.${h}`);
      assert.ok(!(t.annotations.readOnlyHint && t.annotations.destructiveHint), `${t.name} is not both read-only and destructive`);
    }
    assert.equal(new Set(tools.map((t) => t.title)).size, tools.length, "titles are unique");
  });

  test(`${where}: a tool that asks for confirmed_by_user or quoted_credits is destructive; publish, delete, approve and reject are`, () => {
    for (const t of tools) {
      const props = Object.keys((t.inputSchema as { properties?: object }).properties ?? {});
      if (props.includes("confirmed_by_user") || props.includes("quoted_credits")) assert.equal(t.annotations.destructiveHint, true, t.name);
    }
    const by = new Map(tools.map((t) => [t.name, t.annotations]));
    for (const n of ["publish_item", "delete_item", "approve_item", "reject_item", "delete_webhook", "delete_rss_watch", "studio_start_run", "studio_generate"]) {
      assert.equal(by.get(n)!.destructiveHint, true, n);
      assert.equal(by.get(n)!.readOnlyHint, false, n);
    }
    assert.equal(by.get("publish_item")!.openWorldHint, true);
    for (const n of ["list_connections", "list_packs", "get_pack", "list_pending_reviews", "studio_get_run", "studio_list_agents"]) {
      assert.equal(by.get(n)!.readOnlyHint, true, n);
    }
  });
}

test("the hosted file tools differ only where they work differently: a download is a link, an upload reads a link", () => {
  assert.deepEqual(Object.keys(HTTP_TOOL_ANNOTATIONS).sort(), ["studio_download_asset", "studio_upload"]);
  assert.equal(TOOL_ANNOTATIONS.studio_download_asset.readOnlyHint, false);
  assert.equal(HTTP_TOOL_ANNOTATIONS.studio_download_asset!.readOnlyHint, true);
  assert.equal(HTTP_TOOL_ANNOTATIONS.studio_upload!.openWorldHint, true);
});

test("annotating keeps each tool's name, description and input schema as they were", () => {
  const [first] = annotateTools([TOOLS[0]], false);
  const { title: _t, annotations: _a, ...rest } = first;
  assert.deepEqual(rest, TOOLS[0]);
});
