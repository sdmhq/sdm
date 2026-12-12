# SDM (Social Digital Marketer) — MCP server, CLI, SDKs and agent skill

[![npm @sdmhq/mcp](https://img.shields.io/npm/v/@sdmhq/mcp?label=%40sdmhq%2Fmcp)](https://www.npmjs.com/package/@sdmhq/mcp)
[![npm @sdmhq/cli](https://img.shields.io/npm/v/@sdmhq/cli?label=%40sdmhq%2Fcli)](https://www.npmjs.com/package/@sdmhq/cli)
[![PyPI sdmhq](https://img.shields.io/pypi/v/sdmhq?label=sdmhq)](https://pypi.org/project/sdmhq/)
[![SDM MCP server on Glama](https://glama.ai/mcp/servers/sdmhq/sdm/badges/score.svg)](https://glama.ai/mcp/servers/sdmhq/sdm)

**SDM — [Social Digital Marketer](https://socialdigitalmarketer.com)** is an AI social media manager. This repository
lets your AI assistant or your own code use it: turn a link or an idea into posts for every channel, send them for
review, schedule or publish them, and read how they did.

**Nothing is ever published without a person's approval.** Every post needs an approval from someone in your workspace
first, the server refuses to publish anything that isn't approved, and the MCP tools that approve or publish refuse to
run unless you said yes to that exact action in the conversation (`confirmed_by_user`).

| What | Install | Docs |
|---|---|---|
| MCP server | `npx -y @sdmhq/mcp` (bin `sdm-mcp`) | [packages/mcp](packages/mcp/README.md) |
| Hosted MCP server | `https://app.socialdigitalmarketer.com/mcp` (streamable HTTP) | [below](#hosted-mcp-server) |
| CLI | `npm install -g @sdmhq/cli` (bin `sdm`) | [packages/cli](packages/cli/README.md) |
| TypeScript SDK | `npm install @sdmhq/sdk` | [packages/sdk](packages/sdk/README.md) |
| Python SDK | `pip install sdmhq` (`import sdm`) | [packages/sdk-python](packages/sdk-python/README.md) |
| Agent skill | `skills/sdm/SKILL.md` | [skills/sdm](skills/sdm/SKILL.md) |
| REST API | `https://app.socialdigitalmarketer.com/api/v1` | [OpenAPI](https://app.socialdigitalmarketer.com/api/v1/openapi.json) |

## 1. Get an API key

Sign in at [app.socialdigitalmarketer.com](https://app.socialdigitalmarketer.com), then open **Settings → API**
(`/studio/api`) and create a key. It starts with `sdm_live_` and is shown once. Keep it in an environment variable
rather than typing it into commands:

```bash
export SDM_API_KEY=sdm_live_...   # or put it in your shell profile or a secrets manager
```

API access is on every plan, free accounts included. Approving needs a second, approve-only key (Settings → API, only the
`approve` scope ticked); give it to the MCP server as `SDM_APPROVE_API_KEY`, or use it with `sdm approve`.

## 2. Add SDM to your AI assistant

Every client can run the npm package locally (stdio) with your key in `SDM_API_KEY`. Clients that speak streamable HTTP
can use the hosted server instead: add the URL and sign in to SDM in your browser (OAuth; you choose the workspace and
what the app may do), or send your key in an `Authorization: Bearer` header.

### Claude Code

As a plugin (MCP server and skill together; Claude Code asks for your key when you enable it):

```text
/plugin marketplace add sdmhq/sdm
/plugin install sdm@sdmhq
```

Or just the MCP server:

```bash
claude mcp add sdm -e SDM_API_KEY="$SDM_API_KEY" -- npx -y @sdmhq/mcp
# hosted (then run /mcp, choose sdm and sign in):
claude mcp add --transport http sdm https://app.socialdigitalmarketer.com/mcp
```

### Claude Desktop

Add this to `claude_desktop_config.json` (macOS: `~/Library/Application Support/Claude/`, Windows: `%APPDATA%\Claude\`)
and restart Claude:

```json
{
  "mcpServers": {
    "sdm": {
      "command": "npx",
      "args": ["-y", "@sdmhq/mcp"],
      "env": { "SDM_API_KEY": "sdm_live_..." }
    }
  }
}
```

In Claude Desktop and claude.ai you can also add the hosted server as a custom connector: **Settings → Connectors → Add
custom connector**, URL `https://app.socialdigitalmarketer.com/mcp`, then sign in to SDM.

### Cursor

Add this to `~/.cursor/mcp.json` (or `.cursor/mcp.json` in a project):

```json
{
  "mcpServers": {
    "sdm": {
      "command": "npx",
      "args": ["-y", "@sdmhq/mcp"],
      "env": { "SDM_API_KEY": "${env:SDM_API_KEY}" }
    }
  }
}
```

Hosted: `"sdm": { "url": "https://app.socialdigitalmarketer.com/mcp", "headers": { "Authorization": "Bearer ${env:SDM_API_KEY}" } }`.

### VS Code (GitHub Copilot)

Add this to `.vscode/mcp.json` (or run **MCP: Add Server**); VS Code asks for the key once and stores it securely:

```json
{
  "inputs": [{ "type": "promptString", "id": "sdm-api-key", "description": "SDM API key (sdm_live_...)", "password": true }],
  "servers": {
    "sdm": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "@sdmhq/mcp"],
      "env": { "SDM_API_KEY": "${input:sdm-api-key}" }
    }
  }
}
```

Hosted: `"sdm": { "type": "http", "url": "https://app.socialdigitalmarketer.com/mcp", "headers": { "Authorization": "Bearer ${input:sdm-api-key}" } }`.
SDM is also in the [MCP Registry](https://registry.modelcontextprotocol.io) as `io.github.sdmhq/sdm`, so it shows up in
VS Code's MCP server gallery.

### Windsurf

Add this to `~/.codeium/windsurf/mcp_config.json`:

```json
{
  "mcpServers": {
    "sdm": {
      "command": "npx",
      "args": ["-y", "@sdmhq/mcp"],
      "env": { "SDM_API_KEY": "${env:SDM_API_KEY}" }
    }
  }
}
```

Hosted: `"sdm": { "serverUrl": "https://app.socialdigitalmarketer.com/mcp", "headers": { "Authorization": "Bearer ${env:SDM_API_KEY}" } }`.

### Gemini CLI

As an extension (the hosted MCP server and the skill together; Gemini CLI opens SDM's sign-in page the first time):

```bash
gemini extensions install https://github.com/sdmhq/sdm
```

Or just the MCP server:

```bash
gemini mcp add -e SDM_API_KEY="$SDM_API_KEY" sdm npx -y @sdmhq/mcp
# hosted (Gemini CLI opens SDM's sign-in page; or add -H "Authorization: Bearer $SDM_API_KEY"):
gemini mcp add --transport http sdm https://app.socialdigitalmarketer.com/mcp
```

### Codex

```bash
codex mcp add sdm --env SDM_API_KEY="$SDM_API_KEY" -- npx -y @sdmhq/mcp
```

Hosted, in `~/.codex/config.toml` (Codex reads the key from the environment variable you name):

```toml
[mcp_servers.sdm]
url = "https://app.socialdigitalmarketer.com/mcp"
bearer_token_env_var = "SDM_API_KEY"
```

### ChatGPT

ChatGPT connects to hosted MCP servers only. Turn on **Settings → Apps & Connectors → Advanced settings → Developer
mode**, then **Create**: name `SDM — Social Digital Marketer`, MCP server URL
`https://app.socialdigitalmarketer.com/mcp`, authentication OAuth, and sign in to SDM.

### Any other MCP client

Run `npx -y @sdmhq/mcp` over stdio with `SDM_API_KEY` set, or connect to `https://app.socialdigitalmarketer.com/mcp`
over streamable HTTP with `Authorization: Bearer <key>`. Optional settings for the local server:

| Variable | Meaning |
|---|---|
| `SDM_API_KEY` | Required. Your API key. |
| `SDM_APPROVE_API_KEY` | Optional. An approve-only key; `approve_item` and `reject_item` use it. |
| `SDM_API_URL` | Optional. Another SDM instance; defaults to `https://app.socialdigitalmarketer.com`. |

## Hosted MCP server

`https://app.socialdigitalmarketer.com/mcp` serves the same tools as the npm package over streamable HTTP, so you need
nothing installed. Clients that sign in with OAuth (Claude, ChatGPT, Claude Code, Gemini CLI) open SDM's sign-in page:
you choose the workspace and what the app may do, and can disconnect it any time in Studio → API → Connected apps.
Approving posts is never allowed unless you tick it, and even then the app must ask you before each approval. Other
clients send your key as `Authorization: Bearer sdm_live_...` (never in the URL).

## 3. The CLI and the SDKs

```bash
npm install -g @sdmhq/cli
sdm login                      # asks for the key; or set SDM_API_KEY
sdm draft https://example.com/my-article --wait
```

```ts
import { Sdm } from "@sdmhq/sdk";
const sdm = Sdm({ apiKey: process.env.SDM_API_KEY! });
const { packs } = await sdm.listPacks();
```

```python
import os
from sdm import Sdm
sdm = Sdm(api_key=os.environ["SDM_API_KEY"])
packs = sdm.list_packs()
```

## The approval rule

SDM never publishes on its own. A post goes out only after a person in your workspace approved its exact content:

1. A draft is written (by you, by SDM's AI, or by your assistant).
2. It is submitted for review, and an owner or admin approves it. The approval is tied to the content they saw; editing
   the post clears it.
3. Only then can it be published or scheduled, and the CLI and the MCP tools ask for one more confirmation first.

Assistants must ask you before `approve_item`, `reject_item`, `publish_item` and every tool that deletes, spends credits
or sends data elsewhere, and pass `confirmed_by_user: true` only after you said yes. They refuse to run without it.

## What's in this repository

```text
packages/mcp          @sdmhq/mcp, the MCP server
packages/cli          @sdmhq/cli, the sdm command
packages/sdk          @sdmhq/sdk, the TypeScript SDK
packages/sdk-python   sdmhq, the Python SDK
skills/sdm/SKILL.md   the agent skill (Claude Code, Cursor, Gemini CLI, skills.sh, ClawHub)
.claude-plugin/       Claude Code plugin and marketplace
.cursor-plugin/       Cursor plugin
gemini-extension.json Gemini CLI extension
server.json           MCP Registry entry (io.github.sdmhq/sdm)
```

This repository is published from SDM's main codebase on every release; pull requests are read, and fixes land in the
next release. Report security issues as described in [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE) © 2026 Phronesis AI Lab. SDM — Social Digital Marketer — is a product of Phronesis AI Lab.
