import { describe, expect, it } from "vitest";
import { explainScoreChange, utilization } from "../src/analysis.js";
import { EXAMPLE_NOTICE, FixtureProvider } from "../src/providers/fixture.js";
import { NotFoundError } from "../src/types.js";

const NOW = new Date("2026-06-17T12:00:00Z");
const provider = new FixtureProvider({ now: () => NOW });

describe("FixtureProvider", () => {
  it("is labelled as example data", () => {
    expect(provider.isExample).toBe(true);
    expect(EXAMPLE_NOTICE).toMatch(/^EXAMPLE DATA/);
  });

  it("lists 12 monthly snapshots newest first, on the 1st", async () => {
    const list = await provider.listSnapshots();
    expect(list).toHaveLength(12);
    expect(list[0]?.pulledOn).toBe("2026-06-01");
    expect(list[11]?.pulledOn).toBe("2025-07-01");
    expect(list.every((s) => s.pulledOn.endsWith("-01"))).toBe(true);
    const dates = list.map((s) => s.pulledOn);
    expect([...dates].sort().reverse()).toEqual(dates);
  });

  it("is deterministic within the same month", async () => {
    const other = new FixtureProvider({ now: () => new Date("2026-06-30T00:00:00Z") });
    expect(await other.getSnapshot()).toEqual(await provider.getSnapshot());
  });

  it("defaults to latest and throws NotFoundError for unknown ids", async () => {
    const list = await provider.listSnapshots();
    expect((await provider.getSnapshot()).id).toBe(list[0]?.id);
    await expect(provider.getSnapshot("nope")).rejects.toBeInstanceOf(NotFoundError);
  });

  it("returns copies that callers cannot use to mutate the fixture", async () => {
    const a = await provider.getSnapshot();
    a.tradelines.length = 0;
    expect((await provider.getSnapshot()).tradelines.length).toBeGreaterThan(0);
  });

  it("is internally consistent in every snapshot", async () => {
    for (const info of await provider.listSnapshots()) {
      const s = await provider.getSnapshot(info.id);
      expect(s.inquiries.every((i) => i.date <= s.pulledOn)).toBe(true);
      expect(s.tradelines.every((t) => t.openedOn <= s.pulledOn)).toBe(true);
      expect(s.collections.every((c) => c.openedOn <= s.pulledOn)).toBe(true);
      expect(new Set(s.tradelines.map((t) => t.id)).size).toBe(s.tradelines.length);
      for (const t of s.tradelines) {
        expect(t.paymentHistory).toHaveLength(24);
        expect(t.paymentHistory.every((p) => p.month < s.pulledOn.slice(0, 7))).toBe(true);
        expect(t.balance).toBeGreaterThanOrEqual(0);
        if (t.closedOn) expect(t.closedOn <= s.pulledOn).toBe(true);
      }
      for (const r of s.scores) {
        expect(r.score).toBeGreaterThanOrEqual(r.range.min);
        expect(r.score).toBeLessThanOrEqual(r.range.max);
      }
    }
  });

  it("has the documented shape in the latest snapshot", async () => {
    const s = await provider.getSnapshot();
    expect(s.tradelines.length).toBeGreaterThanOrEqual(7);
    expect(s.tradelines.length).toBeLessThanOrEqual(9);
    expect(s.inquiries.filter((i) => i.kind === "hard").length).toBeGreaterThanOrEqual(4);
    expect(s.inquiries.some((i) => i.kind === "soft")).toBe(true);
    expect(s.collections).toHaveLength(2);
    expect(s.publicRecords).toHaveLength(0);
    expect(s.tradelines.some((t) => t.isAuthorizedUser)).toBe(true);
    expect(s.tradelines.some((t) => t.status === "closed")).toBe(true);
    expect(s.scores.filter((r) => r.model === "VantageScore 3.0")).toHaveLength(3);
    expect(s.scores.filter((r) => r.model === "FICO Score 8").map((r) => r.bureau)).toEqual(["experian"]);
    expect(JSON.stringify(s)).not.toMatch(/ssn|social/i);
  });

  it("excludes accounts and inquiries that postdate older snapshots", async () => {
    const list = await provider.listSnapshots();
    const oldest = await provider.getSnapshot(list[11]?.id);
    const latest = await provider.getSnapshot();
    expect(oldest.tradelines.length).toBeLessThan(latest.tradelines.length);
    expect(oldest.inquiries.length).toBeLessThan(latest.inquiries.length);
  });

  it("tells the story: utilization ~18% to ~46% and a ~30 point drop in the latest pull", async () => {
    const [latest, previous] = await Promise.all(
      (await provider.listSnapshots()).slice(0, 2).map((s) => provider.getSnapshot(s.id)),
    );
    if (!latest || !previous) throw new Error("missing snapshots");
    const before = utilization(previous).overall?.percent ?? 0;
    const after = utilization(latest).overall?.percent ?? 0;
    expect(before).toBeGreaterThan(16);
    expect(before).toBeLessThan(21);
    expect(after).toBeGreaterThan(44);
    expect(after).toBeLessThan(48);

    const result = explainScoreChange(previous, latest);
    const vantage = result.delta.filter((d) => d.model === "VantageScore 3.0");
    expect(vantage).toHaveLength(3);
    for (const d of vantage) expect(d.change).toBeLessThanOrEqual(-28);
    expect(new Set(vantage.map((d) => d.change)).size).toBeGreaterThan(1);
    expect(result.drivers[0]?.kind).toBe("utilization");
    expect(result.drivers.some((d) => d.kind === "hard_inquiries")).toBe(true);
  });

  it("keeps a 30-day late payment ageing in every snapshot", async () => {
    for (const info of await provider.listSnapshots()) {
      const retail = (await provider.getSnapshot(info.id)).tradelines.find((t) => t.id === "tl-retail");
      expect(retail?.paymentHistory.filter((p) => p.status === "30").map((p) => p.month)).toEqual(["2025-04"]);
    }
  });
});
