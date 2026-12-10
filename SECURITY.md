# Security policy

SDM (Social Digital Marketer) is built by Phronesis AI Lab. This policy covers the packages in this repository
(`@sdmhq/mcp`, `@sdmhq/cli`, `@sdmhq/sdk`, `sdmhq`), the hosted MCP server at `https://app.socialdigitalmarketer.com/mcp`
and the API at `https://app.socialdigitalmarketer.com/api/v1`.

## Reporting a vulnerability

Email **security@socialdigitalmarketer.com** (or hello@socialdigitalmarketer.com with "security" in the subject). Please
don't open a public issue for a vulnerability. Include what you found, how to reproduce it and what it lets someone do.
We aim to reply within a few working days and will tell you when it is fixed.

Please test only against your own workspace, don't read or change other people's data, and don't degrade the service.
We won't take action against research done in good faith under these rules.

## Supported versions

Only the latest release of each package gets fixes. All four packages share one version number.

## How the packages handle your key

- The API key is read from `SDM_API_KEY` (or the CLI's `~/.sdm.json`, written with mode 0600). It is sent only as an
  `Authorization: Bearer` header, never in a URL, and never printed in full.
- Plain `http://` is refused for any host other than `localhost`, so a key is never sent unencrypted.
- Publishing is never automatic: the server refuses to publish content no person approved, and the MCP tools that
  approve, publish, delete or spend credits refuse to run without `confirmed_by_user: true`.
