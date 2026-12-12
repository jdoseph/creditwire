import { addDays, addMonths, monthsBetween, toISO } from "../dates.js";
import {
  BUREAUS,
  NotFoundError,
  type Bureau,
  type CreditSnapshot,
  type Inquiry,
  type PaymentMonth,
  type PaymentStatus,
  type ScoreReading,
  type SnapshotInfo,
  type Tradeline,
} from "../types.js";
import type { CreditProvider } from "./provider.js";

export const EXAMPLE_NOTICE = "EXAMPLE DATA: fictional fixture, not a real person's credit report";

const SNAPSHOT_COUNT = 12;

interface TradelineSpec extends Omit<Tradeline, "balance" | "paymentHistory" | "lastReportedOn"> {
  balanceAt: (monthsAgo: number, pulledOn: string) => number;
  lateMonths?: string[];
}

const wiggle = (monthsAgo: number): number => ((monthsAgo * 37) % 5) - 2;

/** Balances are flat except for a small deterministic wobble, then a run-up in the newest pull. */
const revolving = (steady: number, runUp: number) => (monthsAgo: number) =>
  monthsAgo === 0 ? runUp : steady + wiggle(monthsAgo) * 50;

const amortizing = (original: number, perMonth: number) => (openedOn: string, pulledOn: string) =>
  Math.max(0, original - perMonth * monthsBetween(openedOn, pulledOn));

const BASE_SCORES = { equifax: 745, experian: 742, transunion: 739 } as const;
const RUN_UP_DROP = { equifax: 29, experian: 31, transunion: 30 } as const;
const FICO_BASE = 738;
const FICO_DROP = 33;
const SCORE_WIGGLE = [0, 0, 0, 1, 1, 2, -3, 2, 2, 3, 3, 2];

export class FixtureProvider implements CreditProvider {
  readonly name = "fixture";
  readonly isExample = true;
  private readonly snapshots: CreditSnapshot[];

  constructor(options: { now?: () => Date } = {}) {
    const today = toISO((options.now ?? (() => new Date()))());
    this.snapshots = buildSnapshots(addDays(today, 1 - Number(today.slice(8, 10))));
  }

  async listSnapshots(): Promise<SnapshotInfo[]> {
    return this.snapshots.map(({ id, pulledOn }) => ({ id, pulledOn }));
  }

  async getSnapshot(id?: string): Promise<CreditSnapshot> {
    const found = id === undefined ? this.snapshots[0] : this.snapshots.find((s) => s.id === id);
    if (!found) throw new NotFoundError(`No snapshot with id "${id}"`);
    return structuredClone(found);
  }
}

function buildSnapshots(anchor: string): CreditSnapshot[] {
  const ago = (months: number, dayOffset = 0) => addDays(addMonths(anchor, -months), dayOffset);
  const allBureaus: Bureau[] = [...BUREAUS];

  const autoOpened = ago(23, 8);
  const mastercardOpened = ago(7, 9);
  const autoBalance = amortizing(24000, 380);
  const studentOpened = ago(72);
  const studentBalance = amortizing(18000, 150);

  const specs: TradelineSpec[] = [
    {
      id: "tl-visa",
      bureau: allBureaus,
      creditor: "Northwind Bank Visa",
      type: "credit_card",
      status: "open",
      openedOn: ago(108, 3),
      creditLimit: 12000,
      isAuthorizedUser: false,
      balanceAt: revolving(3400, 9800),
    },
    {
      id: "tl-mastercard",
      bureau: allBureaus,
      creditor: "Harbor Rewards Mastercard",
      type: "credit_card",
      status: "open",
      openedOn: mastercardOpened,
      creditLimit: 8000,
      isAuthorizedUser: false,
      balanceAt: revolving(2200, 5600),
    },
    {
      id: "tl-retail",
      bureau: ["equifax", "transunion"],
      creditor: "Maple & Co Store Card",
      type: "retail_card",
      status: "open",
      openedOn: ago(36, 5),
      creditLimit: 3000,
      isAuthorizedUser: false,
      balanceAt: (monthsAgo) => (monthsAgo === 0 ? 1500 : 700),
      lateMonths: [ago(14).slice(0, 7)],
    },
    {
      id: "tl-au-visa",
      bureau: allBureaus,
      creditor: "Cedar Credit Union Visa (authorized user)",
      type: "credit_card",
      status: "open",
      openedOn: ago(144, 11),
      creditLimit: 15000,
      isAuthorizedUser: true,
      balanceAt: () => 600,
    },
    {
      id: "tl-auto",
      bureau: allBureaus,
      creditor: "Lakeside Auto Finance",
      type: "auto_loan",
      status: "open",
      openedOn: autoOpened,
      originalAmount: 24000,
      monthlyPayment: 450,
      isAuthorizedUser: false,
      balanceAt: (_, pulledOn) => autoBalance(autoOpened, pulledOn),
    },
    {
      id: "tl-student",
      bureau: ["experian", "transunion"],
      creditor: "Keystone Student Loans",
      type: "student_loan",
      status: "open",
      openedOn: studentOpened,
      originalAmount: 18000,
      monthlyPayment: 210,
      isAuthorizedUser: false,
      balanceAt: (_, pulledOn) => studentBalance(studentOpened, pulledOn),
    },
    {
      id: "tl-old-orchard",
      bureau: ["equifax", "experian"],
      creditor: "Old Orchard Card",
      type: "credit_card",
      status: "closed",
      openedOn: ago(132, 14),
      closedOn: ago(36, 20),
      creditLimit: 5000,
      isAuthorizedUser: false,
      balanceAt: () => 0,
    },
    {
      id: "tl-brightpath",
      bureau: ["experian", "transunion"],
      creditor: "Brightpath Personal Loan",
      type: "personal_loan",
      status: "paid_off",
      openedOn: ago(84, 2),
      closedOn: ago(48, 17),
      originalAmount: 6000,
      isAuthorizedUser: false,
      balanceAt: () => 0,
    },
  ];

  const inquiries: Inquiry[] = [
    { id: "inq-northwind", bureau: "experian", creditor: "Northwind Bank", date: ago(19, 4), kind: "hard" },
    { id: "inq-cedar", bureau: "equifax", creditor: "Cedar Credit Union", date: ago(15, 11), kind: "hard" },
    { id: "inq-lakeside", bureau: "transunion", creditor: "Lakeside Auto Finance", date: autoOpened, kind: "hard" },
    { id: "inq-harbor", bureau: "equifax", creditor: "Harbor Rewards Mastercard", date: mastercardOpened, kind: "hard" },
    { id: "inq-summit", bureau: "experian", creditor: "Summit Travel Card", date: ago(0, -12), kind: "hard" },
    { id: "inq-granite", bureau: "transunion", creditor: "Granite Bank (prescreened offer)", date: ago(5, 15), kind: "soft" },
    { id: "inq-northwind-review", bureau: "equifax", creditor: "Northwind Bank (account review)", date: ago(3, 6), kind: "soft" },
  ];

  const collections: CreditSnapshot["collections"] = [
    {
      id: "col-medical",
      bureau: ["experian", "transunion"],
      agency: "Riverside Recovery Services",
      originalCreditor: "Mercy General Hospital",
      amount: 340,
      openedOn: ago(60, 9),
      status: "paid",
      medicalDebt: true,
    },
    {
      id: "col-wireless",
      bureau: allBureaus,
      agency: "Lumen Collections",
      originalCreditor: "Valley Wireless",
      amount: 412,
      openedOn: ago(78, 5),
      status: "unpaid",
      medicalDebt: false,
    },
  ];

  return Array.from({ length: SNAPSHOT_COUNT }, (_, monthsAgo): CreditSnapshot => {
    const pulledOn = addMonths(anchor, -monthsAgo);
    return {
      id: `snap-${pulledOn.slice(0, 7)}`,
      pulledOn,
      scores: scoresFor(monthsAgo),
      tradelines: specs
        .filter((spec) => spec.openedOn <= pulledOn)
        .map((spec) => toTradeline(spec, monthsAgo, pulledOn)),
      inquiries: inquiries.filter((i) => i.date <= pulledOn),
      collections: collections.filter((c) => c.openedOn <= pulledOn),
      publicRecords: [],
    };
  });
}

function toTradeline(spec: TradelineSpec, monthsAgo: number, pulledOn: string): Tradeline {
  const { balanceAt, lateMonths = [], ...rest } = spec;
  const history: PaymentMonth[] = Array.from({ length: 24 }, (_, i) => {
    const month = addMonths(pulledOn, -(i + 1)).slice(0, 7);
    const beforeOpen = month < spec.openedOn.slice(0, 7);
    const afterClose = spec.closedOn !== undefined && month > spec.closedOn.slice(0, 7);
    const status: PaymentStatus = beforeOpen || afterClose ? "na" : lateMonths.includes(month) ? "30" : "ok";
    return { month, status };
  });
  const lastReportedOn = spec.closedOn && spec.closedOn < pulledOn ? spec.closedOn : addDays(pulledOn, -3);
  return { ...rest, balance: balanceAt(monthsAgo, pulledOn), paymentHistory: history, lastReportedOn };
}

const RANGE = { min: 300, max: 850 };
const VANTAGE = "VantageScore 3.0";

function scoresFor(monthsAgo: number): ScoreReading[] {
  const runUp = monthsAgo === 0;
  const factors = [
    "Late payment on a retail account",
    "Collection account on report",
    ...(runUp ? ["Revolving balances are high relative to credit limits", "Recent hard inquiry"] : []),
  ];
  const wobble = SCORE_WIGGLE[monthsAgo] ?? 0;
  const vantage = BUREAUS.map((bureau): ScoreReading => ({
    bureau,
    model: VANTAGE,
    score: BASE_SCORES[bureau] + wobble - (runUp ? RUN_UP_DROP[bureau] : 0),
    range: RANGE,
    factors,
  }));
  const fico: ScoreReading = {
    bureau: "experian",
    model: "FICO Score 8",
    score: FICO_BASE + wobble - (runUp ? FICO_DROP : 0),
    range: RANGE,
    factors,
  };
  return [...vantage, fico];
}
