// Connects to the built stdio server as a real MCP client, lists tools and calls three of them.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const client = new Client({ name: "creditwire-smoke", version: "0.0.0" });
await client.connect(new StdioClientTransport({ command: "node", args: ["dist/cli.js", "stdio"], stderr: "ignore" }));

const { tools } = await client.listTools();
console.log(`tools (${tools.length}): ${tools.map((t) => t.name).join(", ")}`);

const call = async (name, args = {}) => {
  const res = await client.callTool({ name, arguments: args });
  return res.structuredContent ?? JSON.parse(res.content[0].text);
};

const scores = await call("get_scores");
console.log("get_scores:", scores.scores.map((s) => `${s.bureau} ${s.model} ${s.score}`).join("; "));

const why = await call("explain_score_change");
console.log("explain_score_change:", why.drivers.map((d) => `[${d.impact}] ${d.summary}`).join(" | "));

const drops = await call("upcoming_dropoffs", { within_months: 12 });
console.log("upcoming_dropoffs:", JSON.stringify(drops.items ?? drops.dropoffs ?? drops).slice(0, 400));
console.log(scores.disclaimer);
await client.close();
