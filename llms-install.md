# Installing SDM (Social Digital Marketer) MCP server

These steps are for an AI agent (Cline and others) setting up the SDM MCP server for a person.
**SDM — Social Digital Marketer** is an AI social media manager: the server lets the agent draft posts for every
channel, send them for review, schedule or publish them after the person approves, and read how they did.

**Nothing is ever published without a person's approval.** The server refuses to publish an item nobody approved, and
the tools that approve or publish refuse to run unless the person said yes to that exact action in the conversation
(`confirmed_by_user`). Never set `confirmed_by_user` without that yes.

## Prerequisites

- Node.js 18 or newer (`node --version`); the server runs with `npx`.
- An SDM account at https://app.socialdigitalmarketer.com (API access is on every plan, free accounts included).

## 1. Get the person's API key

Ask the person to sign in at https://app.socialdigitalmarketer.com, open **Settings → API** (`/studio/api`) and create a
key. It starts with `sdm_live_` and is shown once. Ask them to paste it; do not invent or guess one, and do not print it
back or write it anywhere except the MCP settings file below.

Approving needs a second, approve-only key (Settings → API, only the `approve` scope ticked), given as
`SDM_APPROVE_API_KEY`: `approve_item` and `reject_item` use it, and a key never approves what it submitted. Without it,
everything else works and the person approves in the app.

## 2. Add the server to the MCP settings

Add this entry under `mcpServers` in the MCP settings file (for Cline: `cline_mcp_settings.json`, opened from the MCP
Servers panel → Configure). Keep any servers already there.

```json
{
  "mcpServers": {
    "sdm": {
      "command": "npx",
      "args": ["-y", "@sdmhq/mcp"],
      "env": {
        "SDM_API_KEY": "sdm_live_..."
      },
      "disabled": false,
      "autoApprove": []
    }
  }
}
```

Leave `autoApprove` empty: the person should see every call that drafts, approves, publishes or spends credits.

Optional environment variables:

| Variable | What it does |
|---|---|
| `SDM_APPROVE_API_KEY` | The approve-only key from step 1 (must differ from `SDM_API_KEY`). |
| `SDM_WORKSPACE_ID` | Act in another workspace the person belongs to (`list_workspaces` shows them). Default: the key's own. |
| `SDM_API_URL` | Another SDM instance's address. Default: `https://app.socialdigitalmarketer.com`. |

### Or: the hosted server (no Node.js needed)

Clients that speak streamable HTTP can use `https://app.socialdigitalmarketer.com/mcp` instead. The client opens SDM's
sign-in page (OAuth) and the person chooses the workspace; or it sends `Authorization: Bearer sdm_live_...`.

```json
{
  "mcpServers": {
    "sdm": {
      "type": "streamableHttp",
      "url": "https://app.socialdigitalmarketer.com/mcp",
      "headers": { "Authorization": "Bearer sdm_live_..." }
    }
  }
}
```

## 3. Check that it works

Call `list_connections`. It changes nothing and returns the person's connected channels (each with `id`, `platform`,
`label` and `status`). An empty list means no channel is connected yet: the person connects one in the app
(**Channels**). Then try `list_packs`.

## Troubleshooting

- `SDM_API_KEY is required`: the `env` block is missing the key.
- A `401` answer: the key was revoked or mistyped; create a new one in Settings → API.
- `403 insufficient_scope`: the key lacks a scope (for example a read-only key cannot draft); create a key with it.
- `has not been approved` when publishing: the item needs an approval first (`submit_for_review`, then the person
  approves with `approve_item`, then `publish_item`).
- `npx` not found: install Node.js 18+ and restart the client.

More: https://github.com/sdmhq/sdm (README, every client's setup) and https://socialdigitalmarketer.com.
