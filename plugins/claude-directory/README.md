# SDM (Social Digital Marketer) for Claude

SDM (Social Digital Marketer) is an AI social media manager. This plugin connects Claude to it: turn a link or an idea
into posts for each channel, send them for review, approve, schedule or publish them, and read how they did.

**Nothing is published without your approval.** Every post needs an approval from a person in your workspace, the
server refuses to publish anything that isn't approved, and the tools that approve or publish run only after you said
yes to that exact action in the conversation.

## What it contains

- The hosted SDM MCP server at `https://app.socialdigitalmarketer.com/mcp?toolset=core`: SDM's core tools (drafts,
  review, approval, scheduling, publishing, insights). When you first use it, Claude opens a sign-in page: you sign in
  to SDM, choose the workspace and what Claude may do. No key is stored on your computer.
- The `sdm` skill, which teaches Claude how to use the tools and when to ask you first.

## Requirements

An SDM account at https://app.socialdigitalmarketer.com with at least one connected channel.

## More

- Website: https://socialdigitalmarketer.com
- Source, other clients, the CLI and the SDKs: https://github.com/sdmhq/sdm
- Security: security@socialdigitalmarketer.com
