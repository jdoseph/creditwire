#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { FixtureProvider } from "./providers/fixture.js";
import type { CreditProvider } from "./providers/provider.js";
import { createServer } from "./server.js";

function selectProvider(): CreditProvider {
  const name = process.env["CREDITWIRE_PROVIDER"] ?? "fixture";
  if (name === "fixture") return new FixtureProvider();
  throw new Error(`Unknown CREDITWIRE_PROVIDER "${name}" (supported: fixture)`);
}

async function main(): Promise<void> {
  const [command = "stdio"] = process.argv.slice(2);
  if (command !== "stdio") throw new Error(`Unknown command "${command}" (supported: stdio)`);
  const provider = selectProvider();
  await createServer(provider).connect(new StdioServerTransport());
  console.error(`creditwire: stdio server ready (provider: ${provider.name})`);
}

main().catch((error: unknown) => {
  console.error(`creditwire: ${error instanceof Error ? error.message : "fatal error"}`);
  process.exit(1);
});
