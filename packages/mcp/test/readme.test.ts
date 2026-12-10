/**
 * ASOS-75 review round 2 (security/medium, deduped from 5 findings across
 * correctness/tests/ux lenses — all the same root cause): README.md used to
 * point readers at docs/mcp-core-loop-audit.md, unqualified, "for the
 * honesty notes on what these inputs do and don't guarantee server-side."
 * That doc's reject_item paragraph is stale — it still describes the
 * pre-ASOS-75 client-side re-fetch-and-refuse mechanism, not the current
 * forward-expectedContentHash-and-rely-on-409 behavior tools.ts actually
 * uses. That doc is outside ASOS-75's permittedExternalPaths
 * (packages/**, docs/api-quickstart.md, app/public/llms-full.txt), so it
 * can't be fixed under this task; instead README.md itself now carries the
 * accurate caveat (a server older than ASOS-74 accepts expectedContentHash
 * without validating it — silent unbound reject, no 409) and no longer
 * sends readers to the stale doc as an unqualified source of truth.
 *
 * This is a source-text regression test, not a behavioral one — it exists
 * so a future edit can't silently drop the caveat or re-add the unqualified
 * pointer. Mutation-checked: reverting README.md's reject_item paragraph to
 * its pre-round-2 wording fails both assertions below (see round-2 notes in
 * the ASOS-75 review notes for the confirmed
 * failure diff), and restoring the fix makes it pass again.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const readme = readFileSync(fileURLToPath(new URL("../README.md", import.meta.url)), "utf-8");

test("README's reject_item section names the ASOS-74-or-later server requirement for the expectedContentHash binding", () => {
  assert.match(
    readme,
    /only against a server on\s+`?ASOS-74`? or later/i,
    "README must caveat that reject_item's content binding is a server-side guarantee, not enforced against an older server",
  );
  assert.match(
    readme,
    /silently|no 409 and no error|accepts the request/i,
    "README must say what an older server does instead: silently accept an unbound reject",
  );
});

test("README no longer sends readers to docs/mcp-core-loop-audit.md as an unqualified source of truth for reject_item's guarantees", () => {
  assert.doesNotMatch(
    readme,
    /See `docs\/mcp-core-loop-audit\.md`\s*\nfor the honesty notes on what these inputs do and don't guarantee\s*\nserver-side\./,
    "the old unqualified pointer must not reappear verbatim",
  );
  // The audit doc itself now describes the server-side binding (conductor fix, ASOS-75 round 4),
  // so it must never describe the removed client-side re-fetch again.
  // The audit doc lives in SDM's main codebase, not in the public mirror of this package (github.com/sdmhq/sdm).
  const auditPath = new URL("../../../docs/mcp-core-loop-audit.md", import.meta.url);
  if (!existsSync(auditPath)) return;
  const audit = readFileSync(auditPath, "utf-8");
  assert.doesNotMatch(audit, /re-reads `list_pending_reviews` itself immediately before rejecting/);
  assert.match(audit, /reject\s+endpoint\s+accepts `expectedContentHash`/);
});

// RFC-0016: every tool, old and new, and every environment variable is documented in the README.
test("README documents every tool and the RFC-0016 environment variables", async () => {
  const { TOOLS } = await import("../src/tools.ts");
  const { STUDIO_TOOLS } = await import("../src/studio.ts");
  for (const tool of [...TOOLS, ...STUDIO_TOOLS]) {
    assert.ok(readme.includes(`\`${tool.name}\``), `README does not document ${tool.name}`);
  }
  for (const name of ["SDM_API_KEY", "SDM_API_URL", "SDM_APPROVE_API_KEY", "SDM_WORKSPACE_ID", "SDM_DOWNLOAD_DIR", "SDM_UPLOAD_DIR"]) {
    assert.ok(readme.includes(name), `README does not mention ${name}`);
  }
  // HTTP header names are case-insensitive; the README writes them in lower case, because the app's
  // tests/brand-name-repo.test.ts forbids the all-caps short form as a word in package READMEs.
  for (const header of ["X-SDM-Client", "X-SDM-Agent-Confirmed"]) {
    assert.ok(readme.toLowerCase().includes(header.toLowerCase()), `README does not mention the ${header} header`);
  }
});
