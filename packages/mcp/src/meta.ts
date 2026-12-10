/**
 * ASOS-936.1: who this server is, as MCP clients and directories show it. The short name is `sdm`; the title carries
 * the full form, so a person meeting it in a client's server list knows what it is. The version is the installed
 * package's own (package.json ships in every npm tarball), so `serverInfo` never disagrees with `npm ls`.
 */
import { createRequire } from "node:module";

const pkg = createRequire(import.meta.url)("../package.json") as { name: string; version: string };

export const PACKAGE_NAME = pkg.name;
export const PACKAGE_VERSION = pkg.version;

export const SERVER_INFO = {
  name: "sdm",
  title: "SDM — Social Digital Marketer",
  version: pkg.version,
  websiteUrl: "https://socialdigitalmarketer.com",
};

/** Sent to the client at initialize; models read it before choosing tools. */
export const SERVER_INSTRUCTIONS =
  "SDM (Social Digital Marketer) drafts, schedules and publishes social media posts for the user's connected channels. " +
  "Nothing is ever published without a person's approval: submit a draft for review, and approve only after the user " +
  "has explicitly said yes in this conversation (approve_item needs confirmed_by_user). Every AI action shows its credit " +
  "cost before it runs. whats_new lists SDM product news the person has not seen yet, and list_capabilities lists what SDM can " +
  "do and which tools, commands and API operations reach each capability.";
