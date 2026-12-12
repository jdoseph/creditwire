import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TokenStore } from "../src/auth.js";
import { MAX_BODY_BYTES, startHttp } from "../src/http.js";
import { FixtureProvider } from "../src/providers/fixture.js";
import { NOW } from "./helpers.js";

let home: string;
let server: Server;
let store: TokenStore;
let base: string;
let token: string;

beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(), "creditwire-http-"));
  process.env["CREDITWIRE_HOME"] = home;
  store = new TokenStore(home);
  token = store.create("test").token;
  server = await startHttp({
    provider: new FixtureProvider({ now: () => NOW }),
    store,
    now: () => NOW,
    port: 0,
    host: "127.0.0.1",
    allowRemote: false,
    log: () => {},
  });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  rmSync(home, { recursive: true, force: true });
});

const initBody = JSON.stringify({
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "t", version: "0" } },
});

function post(headers: Record<string, string>, body = initBody): Promise<Response> {
  return fetch(`${base}/mcp`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers },
    body,
  });
}

function bearer(value: string): Record<string, string> {
  return { authorization: "Bearer " + value };
}

describe("with a valid token", () => {
  it("lists tools and calls get_scores via the real client transport", async () => {
    const client = new Client({ name: "test", version: "0.0.0" });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`${base}/mcp`), {
        requestInit: { headers: { Authorization: "Bearer " + token } },
      }),
    );
    expect((await client.listTools()).tools).toHaveLength(12);
    const result = await client.callTool({ name: "get_scores", arguments: {} });
    expect(result.isError).toBeFalsy();
    expect(JSON.stringify(result.content)).toContain("EXAMPLE DATA");
    await client.close();
  });
});

describe("authentication", () => {
  it("rejects a missing token", async () => {
    const res = await post({});
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toBe("Bearer");
  });

  it("rejects a wrong token", async () => {
    expect((await post(bearer("cw_wrong"))).status).toBe(401);
  });

  it("rejects a revoked token", async () => {
    const { id, token: doomed } = store.create("doomed");
    expect((await post(bearer(doomed))).status).toBe(200);
    store.revoke(id);
    const res = await post(bearer(doomed));
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toBe("Bearer");
  });

  it("serves /healthz without auth and reveals nothing else", async () => {
    const res = await fetch(`${base}/healthz`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
  });
});

describe("request hardening", () => {
  it("rejects a foreign Origin", async () => {
    const res = await post({ ...bearer(token), origin: "https://evil.example" });
    expect(res.status).toBe(403);
  });

  it("accepts a localhost Origin", async () => {
    const res = await post({ ...bearer(token), origin: "http://localhost:3000" });
    expect(res.status).toBe(200);
  });

  it("rejects an oversize body", async () => {
    const big = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "x", params: { pad: "a".repeat(MAX_BODY_BYTES) } });
    const res = await post(bearer(token), big);
    expect(res.status).toBe(413);
  });

  it("returns 404 for unknown paths", async () => {
    expect((await fetch(`${base}/nope`)).status).toBe(404);
  });

  it("refuses a non-loopback host without --allow-remote", async () => {
    await expect(
      startHttp({ provider: new FixtureProvider(), store, port: 0, host: "0.0.0.0", allowRemote: false, log: () => {} }),
    ).rejects.toThrow(/allow-remote/);
  });
});
