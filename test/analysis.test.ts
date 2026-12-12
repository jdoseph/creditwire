import { describe, expect, it } from "vitest";
import {
  accountAge,
  explainScoreChange,
  hardInquiries,
  negativeItems,
  scoreHistory,
  upcomingDropoffs,
  utilization,
  utilizationBand,
} from "../src/analysis.js";
import { addMonths, monthsBetween } from "../src/dates.js";
import type { CreditSnapshot, ScoreReading, Tradeline } from "../src/types.js";

const NOW = "2026-06-17";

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

describe("dates", () => {
  it("clamps month ends and counts whole months", () => {
    expect(addMonths("2026-01-31", 1)).toBe("2026-02-28");
    expect(addMonths("2026-03-15", -15)).toBe("2024-12-15");
    expect(monthsBetween("2026-01-31", "2026-02-28")).toBe(0);
    expect(monthsBetween("2024-06-17", "2026-06-17")).toBe(24);
    expect(monthsBetween("2026-06-17", "2024-06-18")).toBe(-23);
  });
});

describe("utilization", () => {
  it("bands at the documented thresholds", () => {
    expect(["9.9", "10", "29.9", "30", "49.9", "50"].map((p) => utilizationBand(Number(p)))).toEqual([
      "good", "ok", "ok", "high", "high", "very_high",
    ]);
  });

  it("computes overall and per-card figures over open revolving accounts only", () => {
    const result = utilization(
      snap({
        tradelines: [
          card("a", 900, 1000),
          card("b", 100, 9000),
          card("closed", 0, 5000, { status: "closed", closedOn: "2024-01-01" }),
          card("loan", 8000, 10000, { type: "auto_loan", creditLimit: undefined }),
        ],
      }),
    );
    expect(result.overall).toMatchObject({ balance: 1000, limit: 10000, percent: 10, band: "ok" });
    expect(result.overall?.payDownTo10).toBe(0);
    expect(result.cards.map((c) => c.id)).toEqual(["a", "b"]);
    expect(result.highest).toMatchObject({ id: "a", percent: 90, band: "very_high", payDownTo30: 600, payDownTo10: 800 });
  });

  it("computes pay-down amounts overall", () => {
    const { overall } = utilization(snap({ tradelines: [card("a", 5000, 10000)] }));
    expect(overall).toMatchObject({ percent: 50, band: "very_high", payDownTo30: 2000, payDownTo10: 4000 });
  });

  it("returns nulls when there are no revolving limits", () => {
    expect(utilization(snap())).toEqual({ overall: null, cards: [], highest: null });
  });
});

describe("negativeItems", () => {
  it("finds late payments, charge-offs, collections and public records", () => {
    const items = negativeItems(
      snap({
        tradelines: [
          card("late", 0, 1000, {
            paymentHistory: [
              { month: "2026-03", status: "ok" },
              { month: "2026-02", status: "60" },
              { month: "2026-01", status: "30" },
              { month: "2025-12", status: "na" },
            ],
          }),
          card("co", 500, 1000, { status: "charged_off" }),
        ],
        collections: [
          { id: "c1", bureau: ["experian"], agency: "A", originalCreditor: "O", amount: 100, openedOn: "2023-01-01", status: "unpaid", medicalDebt: false },
          { id: "c2", bureau: ["experian"], agency: "A", originalCreditor: "M", amount: 50, openedOn: "2023-01-01", status: "paid", medicalDebt: true },
        ],
        publicRecords: [{ id: "p1", bureau: ["equifax"], type: "bankruptcy_ch7", filedOn: "2020-01-01", status: "discharged" }],
      }),
    );
    expect(items.map((i) => [i.kind, i.severity])).toEqual([
      ["late_payment", "high"],
      ["late_payment", "medium"],
      ["charged_off_account", "high"],
      ["collection", "high"],
      ["collection", "low"],
      ["public_record", "high"],
    ]);
    expect(items[0]?.description).toContain("60 days late in 2026-02");
  });

  it("is empty for a clean report", () => {
    expect(negativeItems(snap({ tradelines: [card("a", 0, 1000)] }))).toEqual([]);
  });
});

describe("hardInquiries", () => {
  const inquiries = [
    { id: "1", bureau: "equifax", creditor: "Recent", date: "2026-05-01", kind: "hard" },
    { id: "2", bureau: "experian", creditor: "Old", date: "2024-07-01", kind: "hard" },
    { id: "3", bureau: "experian", creditor: "Expired", date: "2024-06-01", kind: "hard" },
    { id: "4", bureau: "experian", creditor: "Soft", date: "2026-05-02", kind: "soft" },
  ] as const;

  it("lists hard inquiries within 24 months with scoring status and dropoff", () => {
    const result = hardInquiries(snap({ inquiries: [...inquiries] }), NOW);
    expect(result.map((i) => i.id)).toEqual(["1", "2"]);
    expect(result[0]).toMatchObject({ monthsAgo: 1, stillScored: true, dropOffDate: "2028-05-01" });
    expect(result[1]).toMatchObject({ monthsAgo: 23, stillScored: false, dropOffDate: "2026-07-01" });
  });
});

describe("accountAge", () => {
  it("averages open accounts only", () => {
    const result = accountAge(
      snap({
        tradelines: [
          card("old", 0, 1, { openedOn: "2016-06-17" }),
          card("new", 0, 1, { openedOn: "2025-06-17" }),
          card("closed", 0, 1, { openedOn: "2000-01-01", status: "closed", closedOn: "2010-01-01" }),
        ],
      }),
      NOW,
    );
    expect(result).toMatchObject({ openAccounts: 2, averageMonths: 66 });
    expect(result?.oldest).toMatchObject({ id: "old", months: 120 });
    expect(result?.newest).toMatchObject({ id: "new", months: 12 });
  });

  it("is null with no open accounts", () => {
    expect(accountAge(snap(), NOW)).toBeNull();
  });
});

describe("upcomingDropoffs", () => {
  const report = snap({
    tradelines: [
      card("late", 0, 1000, { paymentHistory: [{ month: "2019-09", status: "30" }] }),
      card("closedgood", 0, 1000, { status: "closed", closedOn: "2016-09-01", paymentHistory: [{ month: "2016-08", status: "ok" }] }),
      card("closedlate", 0, 1000, { status: "closed", closedOn: "2016-09-01", paymentHistory: [{ month: "2016-08", status: "30" }] }),
    ],
    inquiries: [
      { id: "i1", bureau: "equifax", creditor: "Soon", date: "2024-09-01", kind: "hard" },
      { id: "i2", bureau: "equifax", creditor: "Later", date: "2025-09-01", kind: "hard" },
    ],
    collections: [
      { id: "c1", bureau: ["experian"], agency: "Agency", originalCreditor: "Orig", amount: 100, openedOn: "2019-12-05", status: "unpaid", medicalDebt: false },
    ],
    publicRecords: [
      { id: "p1", bureau: ["equifax"], type: "bankruptcy_ch7", filedOn: "2016-10-01", status: "discharged" },
      { id: "p2", bureau: ["equifax"], type: "tax_lien", filedOn: "2019-10-01", status: "released" },
    ],
  });

  it("collects dropoffs in window, sorted, with months remaining and notes", () => {
    const result = upcomingDropoffs(report, NOW, 12);
    const dates = result.map((d) => d.dropOffDate);
    expect(dates).toEqual([...dates].sort());
    const byItem = (text: string) => result.find((d) => d.item.includes(text));
    expect(byItem("Soon")).toMatchObject({ dropOffDate: "2026-09-01", monthsRemaining: 2 });
    expect(byItem("Later")).toBeUndefined();
    expect(byItem("30 days late in 2019-09")).toMatchObject({ dropOffDate: "2026-09-01" });
    expect(byItem("Agency")).toMatchObject({ dropOffDate: "2026-12-05", monthsRemaining: 5 });
    expect(byItem("Agency")?.note).toMatch(/Approximation/);
    expect(byItem("Card closedgood")).toMatchObject({ dropOffDate: "2026-09-01" });
    expect(byItem("Card closedlate")).toBeUndefined();
    expect(byItem("Chapter 7")).toMatchObject({ dropOffDate: "2026-10-01" });
    expect(byItem("Tax lien")?.note).toMatch(/no longer reported/);
  });

  it("respects withinMonths and skips items already past their dropoff", () => {
    const result = upcomingDropoffs(report, NOW, 3);
    expect(result.every((d) => d.dropOffDate <= "2026-09-17")).toBe(true);
    expect(result.length).toBeGreaterThan(0);
    expect(upcomingDropoffs(snap({ collections: report.collections }), "2030-01-01")).toEqual([]);
  });

  it("uses 7 years for chapter 13", () => {
    const result = upcomingDropoffs(
      snap({ publicRecords: [{ id: "p", bureau: ["equifax"], type: "bankruptcy_ch13", filedOn: "2019-07-01", status: "x" }] }),
      NOW,
    );
    expect(result[0]?.dropOffDate).toBe("2026-07-01");
  });
});

describe("scoreHistory", () => {
  const reading = (score: number, model = "VantageScore 3.0"): ScoreReading => ({
    bureau: "equifax",
    model,
    score,
    range: { min: 300, max: 850 },
    factors: [],
  });

  it("builds ascending series per bureau for one model with min/max/change", () => {
    const result = scoreHistory(
      [
        snap({ pulledOn: "2026-03-01", scores: [reading(720), reading(700, "FICO Score 8")] }),
        snap({ pulledOn: "2026-01-01", scores: [reading(740)] }),
        snap({ pulledOn: "2026-02-01", scores: [reading(750)] }),
      ],
      "VantageScore 3.0",
    );
    expect(result).toEqual([
      {
        bureau: "equifax",
        model: "VantageScore 3.0",
        points: [
          { pulledOn: "2026-01-01", score: 740 },
          { pulledOn: "2026-02-01", score: 750 },
          { pulledOn: "2026-03-01", score: 720 },
        ],
        min: 720,
        max: 750,
        change: -20,
      },
    ]);
  });
});

describe("explainScoreChange", () => {
  const scoreOf = (score: number): ScoreReading[] => [
    { bureau: "equifax", model: "VantageScore 3.0", score, range: { min: 300, max: 850 }, factors: ["High balances"] },
  ];

  it("ranks utilization above inquiries and reports observed deltas only", () => {
    const older = snap({ id: "old", scores: [...scoreOf(740)], tradelines: [card("a", 1000, 10000)] });
    const newer = snap({
      id: "new",
      scores: [...scoreOf(710)],
      tradelines: [card("a", 5000, 10000)],
      inquiries: [{ id: "i", bureau: "equifax", creditor: "Lender", date: "2026-05-20", kind: "hard" }],
    });
    const result = explainScoreChange(older, newer);
    expect(result.delta).toEqual([{ bureau: "equifax", model: "VantageScore 3.0", from: 740, to: 710, change: -30 }]);
    expect(result.drivers.map((d) => [d.kind, d.impact])).toEqual([
      ["utilization", "high"],
      ["hard_inquiries", "low"],
    ]);
    expect(result.drivers[0]?.evidence[0]).toContain("10% (ok) to 50% (very_high)");
    expect(result.unexplained).toBe(false);
    expect(result.reasonFactors[0]?.factors).toEqual(["High balances"]);
    expect(result.disclaimer).toMatch(/heuristic/);
  });

  it("ranks a new late payment above everything", () => {
    const older = snap({ tradelines: [card("a", 1000, 10000, { paymentHistory: [{ month: "2026-04", status: "ok" }] })] });
    const newer = snap({
      tradelines: [
        card("a", 6000, 10000, {
          paymentHistory: [{ month: "2026-05", status: "30" }, { month: "2026-04", status: "ok" }],
        }),
      ],
    });
    const result = explainScoreChange(older, newer);
    expect(result.drivers[0]).toMatchObject({ kind: "new_late_payment", impact: "high" });
    expect(result.drivers[1]?.kind).toBe("utilization");
  });

  it("flags new collections", () => {
    const result = explainScoreChange(
      snap(),
      snap({ collections: [{ id: "c", bureau: ["experian"], agency: "A", originalCreditor: "Orig", amount: 90, openedOn: "2026-05-01", status: "unpaid", medicalDebt: false }] }),
    );
    expect(result.drivers.map((d) => d.kind)).toEqual(["new_derogatory"]);
  });

  it("detects opened and closed accounts", () => {
    const older = snap({ tradelines: [card("a", 0, 5000), card("b", 0, 5000)] });
    const newer = snap({
      tradelines: [card("a", 0, 5000), card("b", 0, 5000, { status: "closed", closedOn: "2026-05-01" }), card("c", 0, 2000, { openedOn: "2026-05-10" })],
    });
    const kinds = explainScoreChange(older, newer).drivers.map((d) => d.kind);
    expect(kinds).toEqual(expect.arrayContaining(["accounts_opened", "accounts_closed"]));
    const closed = explainScoreChange(older, newer).drivers.find((d) => d.kind === "accounts_closed");
    expect(closed).toMatchObject({ impact: "medium", direction: "negative" });
    expect(closed?.evidence.join(" ")).toContain("$5,000");
  });

  it("notes installment balance changes of 5% or more", () => {
    const loan = (balance: number) => card("l", balance, 0, { type: "auto_loan", creditLimit: undefined });
    expect(explainScoreChange(snap({ tradelines: [loan(10000)] }), snap({ tradelines: [loan(9000)] })).drivers[0]).toMatchObject({
      kind: "installment_balances",
      direction: "positive",
    });
    expect(explainScoreChange(snap({ tradelines: [loan(10000)] }), snap({ tradelines: [loan(9800)] })).drivers).toEqual([]);
  });

  it("reports unexplained when nothing differs", () => {
    const s = snap({ scores: [...scoreOf(700)], tradelines: [card("a", 1000, 10000)] });
    const result = explainScoreChange(s, { ...s, scores: [...scoreOf(695)] });
    expect(result.unexplained).toBe(true);
    expect(result.drivers).toEqual([]);
  });
});
