import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { connect } from "./helpers.js";

let client: Client;
beforeAll(async () => {
  client = await connect();
});
afterAll(() => client.close());

interface Result {
  isError?: boolean;
  structuredContent?: Record<string, unknown>;
  content: { type: string; text?: string }[];
}

type Json = Record<string, any>;

async function call(name: string, args: Record<string, unknown> = {}): Promise<Result> {
  return (await client.callTool({ name, arguments: args })) as Result;
}

async function data(name: string, args: Record<string, unknown> = {}): Promise<Json> {
  const result = await call(name, args);
  expect(result.isError).toBeFalsy();
  expect(JSON.parse(result.content[0]?.text ?? "")).toEqual(result.structuredContent);
  return result.structuredContent as Json;
}

describe("every tool", () => {
  it("carries the disclaimer and example notice", async () => {
    const calls: [string, Record<string, unknown>][] = [
      ["get_scores", {}],
      ["score_history", {}],
      ["explain_score_change", {}],
      ["list_snapshots", {}],
      ["list_accounts", {}],
      ["get_account", { account_id: "tl-visa" }],
      ["utilization_summary", {}],
      ["negative_items", {}],
      ["hard_inquiries", {}],
      ["upcoming_dropoffs", {}],
      ["account_age_summary", {}],
      ["data_sources", {}],
    ];
    for (const [name, args] of calls) {
      const body = await data(name, args);
      expect(body["disclaimer"], name).toMatch(/not financial advice/);
      expect(body["notice"], name).toMatch(/^EXAMPLE DATA/);
    }
  });
});

describe("tools", () => {
  it("get_scores returns three bureaus", async () => {
    const body = await data("get_scores");
    const vantage = body["scores"].filter((s: { model: string }) => s.model === "VantageScore 3.0");
    expect(vantage).toHaveLength(3);
    expect(body["snapshotId"]).toBe("snap-2026-12");
  });

  it("score_history filters by bureau", async () => {
    const body = await data("score_history", { bureau: "experian", months: 6 });
    expect(body["series"]).toHaveLength(1);
    expect(body["series"][0].bureau).toBe("experian");
    expect(body["series"][0].points.length).toBeLessThanOrEqual(7);
    expect(body["series"][0].change).toBeLessThan(0);
  });

  it("explain_score_change finds the utilization run-up", async () => {
    const body = await data("explain_score_change");
    expect(body["delta"].every((d: { change: number }) => d.change < 0)).toBe(true);
    expect(body["drivers"].map((d: { kind: string }) => d.kind)).toContain("utilization");
    expect(body["unexplained"]).toBe(false);
  });

  it("explain_score_change accepts explicit ids in either order", async () => {
    const body = await data("explain_score_change", {
      from_snapshot_id: "snap-2026-12",
      to_snapshot_id: "snap-2026-11",
    });
    expect(body["from"]).toBe("snap-2026-11");
    expect(body["to"]).toBe("snap-2026-12");
  });

  it("list_snapshots lists 12 pulls newest first", async () => {
    const body = await data("list_snapshots");
    expect(body["snapshots"]).toHaveLength(12);
    expect(body["snapshots"][0].pulledOn).toBe("2026-12-01");
  });

  it("list_accounts filters by status and omits payment history", async () => {
    const open = await data("list_accounts", { status: "open" });
    const closed = await data("list_accounts", { status: "closed" });
    expect(open["accounts"].every((a: { status: string }) => a.status === "open")).toBe(true);
    expect(closed["accounts"].length).toBeGreaterThan(0);
    expect(open["accounts"][0]).not.toHaveProperty("paymentHistory");
  });

  it("get_account returns payment history", async () => {
    const body = await data("get_account", { account_id: "tl-retail" });
    expect(body["account"].paymentHistory.some((p: { status: string }) => p.status === "30")).toBe(true);
  });

  it("utilization_summary reports overall and highest card", async () => {
    const body = await data("utilization_summary");
    expect(body["overall"].percent).toBeGreaterThan(40);
    expect(body["highest"]).not.toBeNull();
  });

  it("negative_items lists a late payment and collections", async () => {
    const kinds = (await data("negative_items"))["items"].map((i: { kind: string }) => i.kind);
    expect(kinds).toEqual(expect.arrayContaining(["late_payment", "collection"]));
  });

  it("hard_inquiries uses the injected clock", async () => {
    const body = await data("hard_inquiries");
    expect(body["inquiries"].length).toBeGreaterThan(0);
    expect(body["inquiries"].every((i: { dropOffDate: string }) => i.dropOffDate > "2026-12-13")).toBe(true);
  });

  it("upcoming_dropoffs respects within_months", async () => {
    const wide = await data("upcoming_dropoffs", { within_months: 24 });
    const narrow = await data("upcoming_dropoffs", { within_months: 1 });
    expect(wide["dropoffs"].length).toBeGreaterThan(narrow["dropoffs"].length);
  });

  it("account_age_summary reports oldest and newest", async () => {
    const body = await data("account_age_summary");
    expect(body["accountAge"].oldest.months).toBeGreaterThan(body["accountAge"].newest.months);
  });

  it("data_sources states read-only and example", async () => {
    const body = await data("data_sources");
    expect(body).toMatchObject({ provider: "fixture", isExample: true, readOnly: true, lastPulledOn: "2026-12-01" });
    expect(body["notExposed"].join(" ")).toMatch(/SSN/);
  });
});

describe("bad ids", () => {
  it.each([
    ["get_scores", { snapshot_id: "nope" }],
    ["get_account", { account_id: "nope" }],
    ["list_accounts", { snapshot_id: "nope" }],
    ["explain_score_change", { from_snapshot_id: "nope" }],
  ])("%s returns isError", async (name, args) => {
    const result = await call(name, args);
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toMatch(/nope/);
  });
});
