import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { FixtureProvider } from "../src/providers/fixture.js";
import { createServer } from "../src/server.js";

export const NOW = new Date("2026-12-13T12:00:00Z");

export async function connect(): Promise<Client> {
  const now = () => NOW;
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await createServer(new FixtureProvider({ now }), { now }).connect(serverSide);
  const client = new Client({ name: "test", version: "0.0.0" });
  await client.connect(clientSide);
  return client;
}
