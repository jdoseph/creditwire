import { describe, expect, it } from "vitest";
import { explainScoreChange, negativeItems, upcomingDropoffs, utilization } from "../src/analysis.js";
import type { CreditSnapshot, Tradeline } from "../src/types.js";

const card = (id: string, balance: number, creditLimit: number, extra: Partial<Tradeline> = {}): Tradeline => ({
  id,
  bureau: ["equifax", "experian", "transunion"],
  creditor: `Card ${id}`,
  type: "credit_card",
  status: "open",
  openedOn: "2020-01-15",
  balance,
  creditLimit,
  paymentHistory: [],
  isAuthorizedUser: false,
  lastReportedOn: "2026-06-01",
  ...extra,
});

const snap = (overrides: Partial<CreditSnapshot> = {}): CreditSnapshot => ({
  id: "s",
  pulledOn: "2026-06-01",
  scores: [],
  tradelines: [],
  inquiries: [],
  collections: [],
  publicRecords: [],
  ...overrides,
});

describe("review regressions", () => {
  it("band follows the rounded displayed percent", () => {
    const older = snap({ tradelines: [card("a", 995, 10000)] }); // 9.95 -> displays 10 (rounds half up)
    const newer = snap({ tradelines: [card("a", 1004, 10000)] });
    const o = utilization(older).overall;
    expect(o?.percent).toBe(10);
    expect(o?.band).toBe("ok");
    const d = explainScoreChange(older, newer).drivers.find((x) => x.kind === "utilization");
    expect(d?.summary ?? "").not.toMatch(/fell by 0/);
  });

  it("does not double count chargeoff and uses the earliest chargeoff month", () => {
    const t = card("a", 500, 1000, {
      status: "charged_off",
      paymentHistory: [
        { month: "2026-03", status: "chargeoff" },
        { month: "2025-11", status: "chargeoff" },
      ],
    });
    const items = negativeItems(snap({ tradelines: [t] }));
    expect(items.map((i) => i.kind)).toEqual(["charged_off_account"]);
    expect(items[0]?.date).toBe("2025-11-01");
    const drop = upcomingDropoffs(snap({ tradelines: [t] }), "2032-09-01", 12);
    expect(drop).toHaveLength(1);
    expect(drop[0]?.dropOffDate).toBe("2032-11-01");
  });

  it("flags tradelines newly appearing as in_collections", () => {
    const r = explainScoreChange(snap(), snap({ tradelines: [card("x", 1, 1, { status: "in_collections" })] }));
    expect(r.drivers.map((x) => x.kind)).toContain("new_derogatory");
  });

  it("closed driver ignores charge-offs and uses the older limit", () => {
    const older = snap({ tradelines: [card("a", 0, 5000), card("b", 0, 3000)] });
    const newer = snap({
      tradelines: [
        card("a", 0, 0, { status: "closed", closedOn: "2026-05-01" }),
        card("b", 0, 3000, { status: "charged_off" }),
      ],
    });
    const closed = explainScoreChange(older, newer).drivers.find((x) => x.kind === "accounts_closed");
    const text = closed?.evidence.join(" ") ?? "";
    expect(text).toContain("$5,000");
    expect(text).not.toContain("Card b");
    const only = explainScoreChange(older, snap({ tradelines: [card("a", 0, 5000), card("b", 0, 3000, { status: "charged_off" })] }));
    expect(only.drivers.map((x) => x.kind)).not.toContain("accounts_closed");
  });

  it("counts 30 -> 60 escalation in the same month", () => {
    const h = (status: "30" | "60") => [{ month: "2026-04", status }];
    const r = explainScoreChange(
      snap({ tradelines: [card("a", 0, 1000, { paymentHistory: h("30") })] }),
      snap({ tradelines: [card("a", 0, 1000, { paymentHistory: h("60") })] }),
    );
    expect(r.drivers[0]).toMatchObject({ kind: "new_late_payment" });
  });

  it("handles installment balance rising from 0", () => {
    const loan = (balance: number) => card("l", balance, 0, { type: "auto_loan", creditLimit: undefined });
    const r = explainScoreChange(snap({ tradelines: [loan(0)] }), snap({ tradelines: [loan(5000)] }));
    expect(r.drivers.map((x) => x.kind)).toContain("installment_balances");
    expect(explainScoreChange(snap({ tradelines: [loan(0)] }), snap({ tradelines: [loan(0)] })).drivers).toEqual([]);
  });
});
