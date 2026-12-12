#!/usr/bin/env node
import { parseArgs } from "node:util";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { TokenStore, resolveHome } from "./auth.js";
import { allowedHostsFromEnv, allowedOriginsFromEnv, startHttp } from "./http.js";
import { ArrayProvider, fromEnv } from "./providers/array.js";
import { FixtureProvider } from "./providers/fixture.js";
import type { CreditProvider } from "./providers/provider.js";
import { createServer } from "./server.js";

function selectProvider(): CreditProvider {
  const name = process.env["CREDITWIRE_PROVIDER"] ?? "fixture";
  if (name === "fixture") return new FixtureProvider();
  if (name === "array") return new ArrayProvider(fromEnv());
  throw new Error(`Unknown CREDITWIRE_PROVIDER "${name}" (supported: fixture, array)`);
}

function tokenCommand(action: string | undefined, args: string[], store: TokenStore, label: string): void {
  if (action === "create") {
    const { id, token } = store.create(label);
    console.error(`creditwire: created token ${id} (${label}); it will not be shown again`);
    console.log(token);
  } else if (action === "list") {
    const rows = store.list();
    if (rows.length === 0) console.log("No tokens.");
    for (const r of rows) {
      console.log(
        [r.id, r.label, `created=${r.createdAt}`, `lastUsed=${r.lastUsedAt ?? "never"}`, `revoked=${r.revokedAt ?? "no"}`].join("\t"),
      );
    }
  } else if (action === "revoke") {
    const [target] = args;
    if (!target) throw new Error("Usage: creditwire token revoke <id>");
    console.error(`creditwire: revoked token ${store.revoke(target)}`);
  } else {
    throw new Error("Usage: creditwire token create|list|revoke");
  }
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      port: { type: "string", default: "8787" },
      host: { type: "string", default: "127.0.0.1" },
      "allow-remote": { type: "boolean", default: false },
      home: { type: "string" },
      label: { type: "string", default: "default" },
    },
  });
  const [command = "stdio", ...rest] = positionals;

  if (command === "stdio") {
    const provider = selectProvider();
    await createServer(provider).connect(new StdioServerTransport());
    console.error(`creditwire: stdio server ready (provider: ${provider.name})`);
  } else if (command === "http") {
    const port = Number(values.port);
    if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error(`Invalid --port "${values.port}"`);
    const provider = selectProvider();
    await startHttp({
      provider,
      store: new TokenStore(resolveHome(values.home)),
      port,
      host: values.host,
      allowRemote: values["allow-remote"],
      allowedOrigins: allowedOriginsFromEnv(),
      allowedHosts: allowedHostsFromEnv(),
    });
    console.error(`creditwire: http server listening on ${values.host}:${port}/mcp (provider: ${provider.name})`);
  } else if (command === "token") {
    const [action, ...args] = rest;
    tokenCommand(action, args, new TokenStore(resolveHome(values.home)), values.label);
  } else {
    throw new Error(`Unknown command "${command}" (supported: stdio, http, token)`);
  }
}

main().catch((error: unknown) => {
  console.error(`creditwire: ${error instanceof Error ? error.message : "fatal error"}`);
  process.exit(1);
});
