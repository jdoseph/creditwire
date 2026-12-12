import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CreditProvider } from "./providers/provider.js";
import { registerTools } from "./tools.js";

export function createServer(provider: CreditProvider, options: { now?: () => Date } = {}): McpServer {
  const server = new McpServer({ name: "creditwire", version: "0.1.0" });
  registerTools(server, provider, options.now ?? (() => new Date()));
  return server;
}
