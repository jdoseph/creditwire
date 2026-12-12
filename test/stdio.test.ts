import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { expect, it } from "vitest";

const CREDITORS = [
  "Northwind", "Harbor Rewards", "Maple & Co", "Cedar Credit Union", "Lakeside",
  "Keystone", "Old Orchard", "Brightpath", "Summit Travel", "Granite Bank",
  "Riverside Recovery", "Mercy General", "Lumen Collections", "Valley Wireless",
];

it("serves tools over built stdio and never logs report content", async () => {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["dist/cli.js"],
    env: { PATH: process.env["PATH"] ?? "", CREDITWIRE_PROVIDER: "fixture" },
    stderr: "pipe",
  });
  let stderr = "";
  transport.stderr?.on("data", (chunk: Buffer) => (stderr += chunk.toString()));

  const client = new Client({ name: "test", version: "0.0.0" });
  await client.connect(transport);

  const { tools } = await client.listTools();
  expect(tools).toHaveLength(12);

  const scores = await client.callTool({ name: "get_scores", arguments: {} });
  expect(scores.isError).toBeFalsy();
  const explain = await client.callTool({ name: "explain_score_change", arguments: {} });
  expect(explain.isError).toBeFalsy();
  expect(JSON.stringify(explain.content)).toContain("Northwind");

  await client.close();
  expect(stderr).toMatch(/stdio server ready/);
  for (const name of CREDITORS) expect(stderr).not.toContain(name);
});
