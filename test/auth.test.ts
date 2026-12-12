import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { TokenStore } from "../src/auth.js";

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "creditwire-auth-"));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

it("never writes the plaintext token and uses mode 0600", () => {
  const store = new TokenStore(home);
  const { token } = store.create("laptop");
  expect(token).toMatch(/^cw_[A-Za-z0-9_-]{43}$/);
  const file = join(home, "tokens.json");
  expect(readFileSync(file, "utf8")).not.toContain(token);
  expect(statSync(file).mode & 0o777).toBe(0o600);
  store.verify(token);
  expect(statSync(file).mode & 0o777).toBe(0o600);
  expect(readFileSync(file, "utf8")).not.toContain(token);
});

it("verifies valid tokens and rejects unknown ones", () => {
  const store = new TokenStore(home);
  const { token } = store.create("a");
  expect(store.verify(token)).toBe(true);
  expect(store.verify(token + "x")).toBe(false);
  expect(store.verify("cw_nope")).toBe(false);
  expect(store.verify("")).toBe(false);
});

it("list omits hashes and records last use", () => {
  const store = new TokenStore(home, () => new Date("2026-01-01T00:00:00Z"));
  const { id, token } = store.create("a");
  store.verify(token);
  const [row] = store.list();
  expect(row).toMatchObject({ id, label: "a", createdAt: "2026-01-01T00:00:00.000Z", lastUsedAt: "2026-01-01T00:00:00.000Z" });
  expect(row).not.toHaveProperty("hash");
});

it("revokes by id and by unique prefix", () => {
  const store = new TokenStore(home);
  const a = store.create("a");
  const b = store.create("b");
  store.revoke(a.id);
  expect(store.verify(a.token)).toBe(false);
  expect(store.verify(b.token)).toBe(true);
  store.revoke(b.id.slice(0, 6));
  expect(store.verify(b.token)).toBe(false);
  expect(store.list().every((r) => r.revokedAt)).toBe(true);
});

it("rejects unknown, empty and ambiguous revoke targets", () => {
  const store = new TokenStore(home);
  expect(() => store.revoke("zzzz")).toThrow(/No token/);
  expect(() => store.revoke("")).toThrow(/required/);
  for (let i = 0; i < 40; i++) store.create(String(i));
  const firstChars = store.list().map((r) => r.id.charAt(0));
  const shared = firstChars.find((c, i) => firstChars.indexOf(c) !== i);
  expect(shared).toBeDefined();
  expect(() => store.revoke(shared ?? "")).toThrow(/matches/);
});
