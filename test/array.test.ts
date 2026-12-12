import { readFileSync } from "node:fs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";
import { ArrayProvider, fromEnv, type ArrayConfig } from "../src/providers/array.js";
import { createServer } from "../src/server.js";
import { NOW } from "./helpers.js";

const sample = readFileSync(new URL("./fixtures/array-sample.json", import.meta.url), "utf8");
const config: ArrayConfig = {
  baseUrl: "https://sandbox.array.io/api",
  clientToken: "CLIENT-SECRET-123",
  reportKey: "REPORTKEY-456",
  displayToken: "DISPLAY-789",
};
const SECRETS = [config.clientToken, config.reportKey, config.displayToken];

interface Call {
  url: URL;
  init: RequestInit;
}

function stub(respond: (init: RequestInit) => Promise<Response>): { fetch: typeof fetch; calls: Call[] } {
  const calls: Call[] = [];
  const fetchStub: typeof fetch = (input, init = {}) => {
    calls.push({ url: new URL(String(input)), init });
    return respond(init);
  };
  return { fetch: fetchStub, calls };
}

const okJson = () => Promise.resolve(new Response(sample, { status: 200 }));
const provider = (s: { fetch: typeof fetch }) => new ArrayProvider(config, { fetch: s.fetch, now: () => NOW });

describe("ArrayProvider requests", () => {
  it("issues only GET /report/v2 with reportKey, displayToken and the client header", async () => {
    const s = stub(okJson);
    await provider(s).getSnapshot();
    expect(s.calls).toHaveLength(1);
    const { url, init } = s.calls[0] as Call;
    expect(init.method).toBe("GET");
    expect(init.redirect).toBe("error");
    expect(init.body).toBeUndefined();
    expect(url.origin + url.pathname).toBe("https://sandbox.array.io/api/report/v2");
    expect(Object.fromEntries(url.searchParams)).toEqual({ reportKey: "REPORTKEY-456", displayToken: "DISPLAY-789" });
    expect((init.headers as Record<string, string>)["x-credmo-client-token"]).toBe("CLIENT-SECRET-123");
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it("exposes nothing beyond the CreditProvider interface", () => {
    const p = provider(stub(okJson));
    const members = new Set([...Object.getOwnPropertyNames(Object.getPrototypeOf(p)), ...Object.keys(p)]);
    expect([...members].sort()).toEqual(["constructor", "getSnapshot", "isExample", "listSnapshots", "name"]);
  });

  it("lists exactly one snapshot whose id derives from the report key hash", async () => {
    const p = provider(stub(okJson));
    const list = await p.listSnapshots();
    expect(list).toEqual([{ id: expect.stringMatching(/^array-[0-9a-f]{12}$/), pulledOn: "2026-12-01" }]);
    expect(list[0]?.id).not.toContain("REPORTKEY");
    expect((await p.getSnapshot(list[0]?.id)).id).toBe(list[0]?.id);
    await expect(p.getSnapshot("nope")).rejects.toThrow(/Unknown snapshot/);
  });
});

describe("mapping", () => {
  it("maps scores, tradelines, inquiries and collections, dropping unmappable entries", async () => {
    const snap = await provider(stub(okJson)).getSnapshot();
    expect(snap.pulledOn).toBe("2026-12-01");
    expect(snap.scores.map((x) => [x.bureau, x.score, x.range])).toEqual([
      ["transunion", 712, { min: 300, max: 850 }],
      ["equifax", 705, { min: 300, max: 850 }],
    ]);
    expect(snap.tradelines).toHaveLength(1);
    expect(snap.tradelines[0]).toMatchObject({
      id: "tl-1",
      bureau: ["transunion", "equifax"],
      type: "credit_card",
      balance: 1800,
      creditLimit: 6000,
      isAuthorizedUser: false,
      lastReportedOn: "2026-11-28",
      paymentHistory: [
        { month: "2026-10", status: "ok" },
        { month: "2026-09", status: "30" },
      ],
    });
    expect(snap.inquiries).toEqual([
      { id: "inq-1", bureau: "experian", creditor: "Example Auto Finance", date: "2026-06-02", kind: "hard" },
    ]);
    expect(snap.collections[0]).toMatchObject({ agency: "Example Recovery LLC", amount: 240, status: "unpaid", medicalDebt: true });
    expect(snap.publicRecords).toEqual([]);
  });
});

describe("failures", () => {
  const cases: [string, () => Promise<Response>, RegExp][] = [
    ["401", () => Promise.resolve(new Response(`bad ${SECRETS.join(" ")} body`, { status: 401 })), /HTTP 401/],
    ["500", () => Promise.resolve(new Response("internal CLIENT-SECRET-123", { status: 500 })), /HTTP 500/],
    ["network error", () => Promise.reject(new TypeError(`fetch failed ?reportKey=${config.reportKey}`)), /network error/],
    ["non-JSON", () => Promise.resolve(new Response("<html>", { status: 200 })), /non-JSON/],
    ["bad shape", () => Promise.resolve(new Response("[1,2]", { status: 200 })), /unexpected format/],
  ];
  for (const [name, respond, pattern] of cases) {
    it(`rejects cleanly on ${name} without leaking secrets`, async () => {
      const error = await provider(stub(respond)).getSnapshot().then(
        () => undefined,
        (e: unknown) => e as Error,
      );
      expect(error?.message).toMatch(pattern);
      for (const secret of SECRETS) expect(`${error?.message}${error?.stack}`).not.toContain(secret);
    });
  }

  it("times out via the abort signal", async () => {
    const hang = (init: RequestInit) =>
      new Promise<Response>((_, reject) => {
        if (init.signal?.aborted) reject(init.signal.reason);
        init.signal?.addEventListener("abort", () => reject(init.signal?.reason));
      });
    const realTimeout = AbortSignal.timeout;
    AbortSignal.timeout = () => AbortSignal.abort(new DOMException("t", "TimeoutError"));
    try {
      const error = await provider(stub(hang)).getSnapshot().then(
        () => undefined,
        (e: unknown) => e as Error,
      );
      expect(error?.message).toMatch(/timed out after 15s/);
      for (const secret of SECRETS) expect(error?.message).not.toContain(secret);
    } finally {
      AbortSignal.timeout = realTimeout;
    }
  });
});

describe("fromEnv", () => {
  it("lists every missing variable", () => {
    expect(() => fromEnv({})).toThrow(/ARRAY_CLIENT_TOKEN, ARRAY_REPORT_KEY, ARRAY_DISPLAY_TOKEN/);
  });
  it("defaults to sandbox and honours ARRAY_ENV and ARRAY_BASE_URL", () => {
    const base = { ARRAY_CLIENT_TOKEN: "a", ARRAY_REPORT_KEY: "b", ARRAY_DISPLAY_TOKEN: "c" };
    expect(fromEnv(base).baseUrl).toBe("https://sandbox.array.io/api");
    expect(fromEnv({ ...base, ARRAY_ENV: "production" }).baseUrl).toBe("https://array.io/api");
    expect(fromEnv({ ...base, ARRAY_BASE_URL: "http://localhost:1/api/" }).baseUrl).toBe("http://localhost:1/api");
    expect(() => fromEnv({ ...base, ARRAY_ENV: "dev" })).toThrow(/ARRAY_ENV/);
  });
});

describe("through a real MCP client", () => {
  it("serves get_scores from the array provider", async () => {
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await createServer(provider(stub(okJson)), { now: () => NOW }).connect(serverSide);
    const client = new Client({ name: "test", version: "0.0.0" });
    await client.connect(clientSide);
    const result = (await client.callTool({ name: "get_scores", arguments: {} })) as {
      isError?: boolean;
      structuredContent?: { scores: { bureau: string; score: number }[]; notice?: string };
    };
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent?.scores.map((x) => x.score)).toEqual([712, 705]);
    expect(result.structuredContent?.notice).toBeUndefined();
    await client.close();
  });
});
