import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { afterAll, beforeAll, expect, it } from "vitest";
import { connect } from "./helpers.js";

let client: Client;
beforeAll(async () => {
  client = await connect();
});
afterAll(() => client.close());

const ALLOWED = [
  "account_age_summary",
  "data_sources",
  "explain_score_change",
  "get_account",
  "get_scores",
  "hard_inquiries",
  "list_accounts",
  "list_snapshots",
  "negative_items",
  "score_history",
  "upcoming_dropoffs",
  "utilization_summary",
];

it("exposes exactly the allowlisted tools", async () => {
  const { tools } = await client.listTools();
  expect(tools.map((t) => t.name).sort()).toEqual(ALLOWED);
});

it("exposes no mutating verbs", async () => {
  const { tools } = await client.listTools();
  const verbs = /(^|_)(create|update|delete|remove|write|set|dispute|order|pull|refresh|freeze|unfreeze|submit|send|add|revoke)(_|$)/;
  expect(tools.filter((t) => verbs.test(t.name))).toEqual([]);
});

it("annotates every tool as read-only, non-destructive, closed-world", async () => {
  const { tools } = await client.listTools();
  for (const tool of tools) {
    expect(tool.annotations, tool.name).toMatchObject({
      readOnlyHint: true,
      destructiveHint: false,
      openWorldHint: false,
    });
  }
});
