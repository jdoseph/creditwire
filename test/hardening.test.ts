import { request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TokenStore } from "../src/auth.js";
import { isLoopbackHost, startHttp } from "../src/http.js";
import { FixtureProvider } from "../src/providers/fixture.js";
import { NOW } from "./helpers.js";

let home: string;
let server: Server;
let remote: Server;
let token: string;
const lines: string[] = [];

function start(allowRemote: boolean, allowedHosts: string[] = []): Promise<Server> {
  return startHttp({
    provider: new FixtureProvider({ now: () => NOW }),
    store: new TokenStore(home),
    now: () => NOW,
    port: 0,
    host: "127.0.0.1",
    allowRemote,
    allowedHosts,
    log: (l) => lines.push(l),
  });
}

beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(), "creditwire-hard-"));
  token = new TokenStore(home).create("t").token;
  server = await start(false, ["good.example"]);
  remote = await start(true);
});
afterAll(async () => {
  for (const s of [server, remote]) {
    s.closeAllConnections();
    await new Promise((r) => s.close(r));
  }
  rmSync(home, { recursive: true, force: true });
});

function get(s: Server, path: string, headers: Record<string, string>): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port: (s.address() as AddressInfo).port, path, headers }, (res) => {
      res.resume();
      resolve(res.statusCode ?? 0);
    });
    req.on("error", reject);
    req.end();
  });
}

describe("loopback matching", () => {
  it("matches exactly", () => {
    for (const h of ["localhost", "127.0.0.1", "127.1.2.3", "::1", "[::1]"]) expect(isLoopbackHost(h)).toBe(true);
    for (const h of ["127.evil.com", "127.0.0.1.evil.com", "evil.com", "128.0.0.1"]) expect(isLoopbackHost(h)).toBe(false);
  });
  it("rejects lookalike origins and non-http schemes", async () => {
    const auth = { authorization: "Bearer " + token };
    expect(await get(server, "/mcp", { ...auth, host: "127.0.0.1", origin: "https://127.evil.com" })).toBe(403);
    expect(await get(server, "/mcp", { ...auth, host: "127.0.0.1", origin: "ftp://localhost" })).toBe(403);
  });
  it("refuses a lookalike bind host", async () => {
    await expect(
      startHttp({
        provider: new FixtureProvider({ now: () => NOW }),
        store: new TokenStore(home),
        port: 0,
        host: "127.evil.com",
        allowRemote: false,
      }),
    ).rejects.toThrow(/non-loopback/);
  });
});

describe("Host header check", () => {
  it("rejects foreign hosts including /healthz, allows loopback and allowlisted", async () => {
    expect(await get(server, "/healthz", { host: "evil.com" })).toBe(403);
    expect(await get(server, "/healthz", { host: "localhost:3000" })).toBe(200);
    expect(await get(server, "/healthz", { host: "[::1]:3000" })).toBe(200);
    expect(await get(server, "/healthz", { host: "good.example" })).toBe(200);
  });
  it("is skipped with allowRemote but bearer auth remains", async () => {
    expect(await get(remote, "/healthz", { host: "evil.com" })).toBe(200);
    expect(await get(remote, "/mcp", { host: "evil.com" })).toBe(401);
  });
});

it("logs auth failure for an invalid token without leaking it", async () => {
  lines.length = 0;
  expect(await get(server, "/mcp", { host: "localhost", authorization: "Bearer cw_secretvalue" })).toBe(401);
  expect(lines.some((l) => /auth failure/.test(l))).toBe(true);
  expect(lines.join("\n")).not.toContain("cw_secretvalue");
});

describe("TokenStore robustness", () => {
  it("treats a malformed stored hash as invalid instead of throwing", () => {
    const store = new TokenStore(home);
    const { token: t } = store.create("bad");
    const file = join(home, "tokens.json");
    const records = JSON.parse(readFileSync(file, "utf8")) as { hash: string }[];
    const saved = JSON.stringify(records);
    for (const r of records) r.hash = "abcd";
    writeFileSync(file, JSON.stringify(records));
    expect(store.verify(t)).toBe(false);
    writeFileSync(file, saved);
  });

  it("lastUsedAt write does not undo a revoke that landed after the first read", () => {
    const dir = mkdtempSync(join(tmpdir(), "creditwire-race-"));
    try {
      const store = new TokenStore(dir, () => new Date("2026-01-01T00:00:00Z"));
      const { id, token: t } = store.create("a");
      const internals = store as unknown as { read: () => unknown[] };
      const original = internals.read.bind(store);
      let first = true;
      internals.read = () => {
        const snapshot = original();
        if (first) {
          first = false;
          store.revoke(id);
        }
        return snapshot;
      };
      store.verify(t);
      const [rec] = JSON.parse(readFileSync(join(dir, "tokens.json"), "utf8")) as { revokedAt?: string }[];
      expect(rec?.revokedAt).toBeDefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
