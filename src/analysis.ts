import { addMonths, monthsBetween } from "./dates.js";
import type {
  Bureau,
  CreditSnapshot,
  PaymentStatus,
  PublicRecordType,
  Tradeline,
} from "./types.js";

export const DISCLAIMER = "Educational information from your report data, not financial advice.";

const round1 = (n: number): number => Math.round(n * 10) / 10;
const usd = (n: number): string => `$${Math.round(n).toLocaleString("en-US")}`;
const REVOLVING = new Set(["credit_card", "retail_card", "line_of_credit"]);

// ---------- utilization ----------

export type UtilizationBand = "good" | "ok" | "high" | "very_high";

export function utilizationBand(percent: number): UtilizationBand {
  if (percent < 10) return "good";
  if (percent < 30) return "ok";
  if (percent < 50) return "high";
  return "very_high";
}

export interface UtilizationEntry {
  balance: number;
  limit: number;
  percent: number;
  band: UtilizationBand;
  payDownTo30: number;
  payDownTo10: number;
}

export interface CardUtilization extends UtilizationEntry {
  id: string;
  creditor: string;
}

export interface UtilizationResult {
  overall: UtilizationEntry | null;
  cards: CardUtilization[];
  highest: CardUtilization | null;
}

function entry(balance: number, limit: number): UtilizationEntry {
  const percent = (balance / limit) * 100;
  return {
    balance,
    limit,
    percent: round1(percent),
    band: utilizationBand(round1(percent)),
    payDownTo30: Math.max(0, Math.ceil(balance - limit * 0.3)),
    payDownTo10: Math.max(0, Math.ceil(balance - limit * 0.1)),
  };
}

export function utilization(snapshot: CreditSnapshot): UtilizationResult {
  const revolving = snapshot.tradelines.filter(
    (t) => t.status === "open" && REVOLVING.has(t.type) && (t.creditLimit ?? 0) > 0,
  );
  const cards = revolving
    .map((t): CardUtilization => ({
      id: t.id,
      creditor: t.creditor,
      ...entry(t.balance, t.creditLimit ?? 0),
    }))
    .sort((a, b) => b.percent - a.percent);
  const balance = revolving.reduce((sum, t) => sum + t.balance, 0);
  const limit = revolving.reduce((sum, t) => sum + (t.creditLimit ?? 0), 0);
  return {
    overall: limit > 0 ? entry(balance, limit) : null,
    cards,
    highest: cards[0] ?? null,
  };
}

// ---------- negative items ----------

export type Severity = "low" | "medium" | "high";

export interface NegativeItem {
  kind: "late_payment" | "charged_off_account" | "account_in_collections" | "collection" | "public_record";
  id: string;
  bureau: Bureau[];
  description: string;
  severity: Severity;
  date?: string;
}

const LATE_LABEL: Partial<Record<PaymentStatus, string>> = {
  "30": "30 days late",
  "60": "60 days late",
  "90": "90 days late",
  "120": "120+ days late",
  chargeoff: "charged off",
};

const LATE_SEVERITY: Partial<Record<PaymentStatus, Severity>> = {
  "30": "medium",
  "60": "high",
  "90": "high",
  "120": "high",
  chargeoff: "high",
};

const PUBLIC_RECORD_LABEL: Record<PublicRecordType, string> = {
  bankruptcy_ch7: "Chapter 7 bankruptcy",
  bankruptcy_ch13: "Chapter 13 bankruptcy",
  civil_judgment: "Civil judgment",
  tax_lien: "Tax lien",
};

function latePayments(t: Tradeline): { month: string; status: PaymentStatus }[] {
  return t.paymentHistory.filter((p) => p.status !== "chargeoff" && LATE_LABEL[p.status] !== undefined);
}

function chargeoffMonth(t: Tradeline): string | undefined {
  return t.paymentHistory
    .filter((p) => p.status === "chargeoff")
    .map((p) => p.month)
    .sort()[0];
}

export function negativeItems(snapshot: CreditSnapshot): NegativeItem[] {
  const items: NegativeItem[] = [];
  for (const t of snapshot.tradelines) {
    for (const { month, status } of latePayments(t)) {
      items.push({
        kind: "late_payment",
        id: `${t.id}:${month}`,
        bureau: t.bureau,
        description: `${t.creditor}: ${LATE_LABEL[status]} in ${month}`,
        severity: LATE_SEVERITY[status] ?? "medium",
        date: `${month}-01`,
      });
    }
    if (t.status === "charged_off" || t.status === "in_collections") {
      items.push({
        kind: t.status === "charged_off" ? "charged_off_account" : "account_in_collections",
        id: t.id,
        bureau: t.bureau,
        description: `${t.creditor} is ${t.status === "charged_off" ? "charged off" : "in collections"} (balance ${usd(t.balance)})`,
        severity: "high",
        ...(chargeoffMonth(t) ? { date: `${chargeoffMonth(t)}-01` } : {}),
      });
    }
  }
  for (const c of snapshot.collections) {
    const paid = c.status !== "unpaid";
    items.push({
      kind: "collection",
      id: c.id,
      bureau: c.bureau,
      description: `${c.medicalDebt ? "Medical collection" : "Collection"} placed by ${c.originalCreditor} with ${c.agency}, ${usd(c.amount)}, ${c.status}`,
      severity: !paid ? "high" : c.medicalDebt ? "low" : "medium",
      date: c.openedOn,
    });
  }
  for (const r of snapshot.publicRecords) {
    items.push({
      kind: "public_record",
      id: r.id,
      bureau: r.bureau,
      description: `${PUBLIC_RECORD_LABEL[r.type]} filed ${r.filedOn} (${r.status})`,
      severity: "high",
      date: r.filedOn,
    });
  }
  return items;
}

// ---------- inquiries ----------

export interface HardInquiryInfo {
  id: string;
  bureau: Bureau;
  creditor: string;
  date: string;
  monthsAgo: number;
  stillScored: boolean;
  dropOffDate: string;
}

export function hardInquiries(snapshot: CreditSnapshot, now: string): HardInquiryInfo[] {
  return snapshot.inquiries
    .filter((i) => i.kind === "hard")
    .map((i) => ({
      id: i.id,
      bureau: i.bureau,
      creditor: i.creditor,
      date: i.date,
      monthsAgo: monthsBetween(i.date, now),
      stillScored: monthsBetween(i.date, now) < 12,
      dropOffDate: addMonths(i.date, 24),
    }))
    .filter((i) => i.dropOffDate > now)
    .sort((a, b) => b.date.localeCompare(a.date));
}

// ---------- account age ----------

export interface AgedAccount {
  id: string;
  creditor: string;
  openedOn: string;
  months: number;
}

export interface AccountAge {
  openAccounts: number;
  averageMonths: number;
  oldest: AgedAccount;
  newest: AgedAccount;
}

export function accountAge(snapshot: CreditSnapshot, now: string): AccountAge | null {
  const aged = snapshot.tradelines
    .filter((t) => t.status === "open")
    .map((t): AgedAccount => ({
      id: t.id,
      creditor: t.creditor,
      openedOn: t.openedOn,
      months: monthsBetween(t.openedOn, now),
    }))
    .sort((a, b) => b.months - a.months);
  const oldest = aged[0];
  const newest = aged[aged.length - 1];
  if (!oldest || !newest) return null;
  const total = aged.reduce((sum, a) => sum + a.months, 0);
  return { openAccounts: aged.length, averageMonths: round1(total / aged.length), oldest, newest };
}

// ---------- upcoming dropoffs ----------

export interface Dropoff {
  item: string;
  bureau: Bureau[];
  dropOffDate: string;
  monthsRemaining: number;
  note: string;
}

const APPROX_DELINQUENCY =
  "Approximation: removal is ~7 years from the date of first delinquency; the placed date is used as a proxy.";

export function upcomingDropoffs(snapshot: CreditSnapshot, now: string, withinMonths = 12): Dropoff[] {
  const candidates: (Omit<Dropoff, "monthsRemaining">)[] = [];

  for (const i of hardInquiries(snapshot, now)) {
    candidates.push({
      item: `Hard inquiry by ${i.creditor} (${i.date})`,
      bureau: [i.bureau],
      dropOffDate: i.dropOffDate,
      note: "Hard inquiries stay on the report 24 months and are typically scored for only the first 12.",
    });
  }

  for (const t of snapshot.tradelines) {
    for (const { month, status } of latePayments(t)) {
      candidates.push({
        item: `${t.creditor}: ${LATE_LABEL[status]} in ${month}`,
        bureau: t.bureau,
        dropOffDate: addMonths(`${month}-01`, 84),
        note: "Late payments are removed about 7 years after the late month.",
      });
    }
    const goodStanding = latePayments(t).length === 0;
    if ((t.status === "closed" || t.status === "paid_off") && t.closedOn && goodStanding) {
      candidates.push({
        item: `${t.creditor} (${t.status === "paid_off" ? "paid off" : "closed"} account in good standing)`,
        bureau: t.bureau,
        dropOffDate: addMonths(t.closedOn, 120),
        note: "Closed accounts in good standing can stay up to 10 years from closure; removal timing varies by bureau.",
      });
    }
    if (t.status === "charged_off" || t.status === "in_collections") {
      const month = chargeoffMonth(t);
      const date = month ? `${month}-01` : t.closedOn;
      if (date) {
        candidates.push({
          item: `${t.creditor} (${t.status === "charged_off" ? "charged off" : "in collections"})`,
          bureau: t.bureau,
          dropOffDate: addMonths(date, 84),
          note: APPROX_DELINQUENCY,
        });
      }
    }
  }

  for (const c of snapshot.collections) {
    candidates.push({
      item: `${c.medicalDebt ? "Medical collection" : "Collection"}: ${c.agency} for ${c.originalCreditor} (${usd(c.amount)}, ${c.status})`,
      bureau: c.bureau,
      dropOffDate: addMonths(c.openedOn, 84),
      note: APPROX_DELINQUENCY,
    });
  }

  for (const r of snapshot.publicRecords) {
    const years = r.type === "bankruptcy_ch7" ? 10 : 7;
    const generallyNotReported = r.type === "tax_lien" || r.type === "civil_judgment";
    candidates.push({
      item: `${PUBLIC_RECORD_LABEL[r.type]} filed ${r.filedOn}`,
      bureau: r.bureau,
      dropOffDate: addMonths(r.filedOn, years * 12),
      note: generallyNotReported
        ? "Tax liens and civil judgments are generally no longer reported by the bureaus; shown for completeness."
        : `Bankruptcies are removed ${years} years after filing.`,
    });
  }

  const horizon = addMonths(now, withinMonths);
  return candidates
    .filter((c) => c.dropOffDate > now && c.dropOffDate <= horizon)
    .map((c) => ({ ...c, monthsRemaining: monthsBetween(now, c.dropOffDate) }))
    .sort((a, b) => a.dropOffDate.localeCompare(b.dropOffDate));
}

// ---------- score history ----------

export interface ScoreSeries {
  bureau: Bureau;
  model: string;
  points: { pulledOn: string; score: number }[];
  min: number;
  max: number;
  change: number;
}

export function scoreHistory(snapshots: CreditSnapshot[], model: string): ScoreSeries[] {
  const ordered = [...snapshots].sort((a, b) => a.pulledOn.localeCompare(b.pulledOn));
  const byBureau = new Map<Bureau, ScoreSeries["points"]>();
  for (const s of ordered) {
    for (const r of s.scores.filter((r) => r.model === model)) {
      const points = byBureau.get(r.bureau) ?? [];
      points.push({ pulledOn: s.pulledOn, score: r.score });
      byBureau.set(r.bureau, points);
    }
  }
  return [...byBureau].map(([bureau, points]) => {
    const scores = points.map((p) => p.score);
    return {
      bureau,
      model,
      points,
      min: Math.min(...scores),
      max: Math.max(...scores),
      change: (scores[scores.length - 1] ?? 0) - (scores[0] ?? 0),
    };
  });
}

// ---------- explain score change ----------

export type DriverKind =
  | "new_late_payment"
  | "new_derogatory"
  | "utilization"
  | "hard_inquiries"
  | "accounts_opened"
  | "accounts_closed"
  | "installment_balances";

export interface Driver {
  kind: DriverKind;
  impact: "high" | "medium" | "low";
  direction: "negative" | "positive" | "neutral";
  summary: string;
  evidence: string[];
}

export interface ScoreDelta {
  bureau: Bureau;
  model: string;
  from: number;
  to: number;
  change: number;
}

export interface ScoreChangeExplanation {
  from: string;
  to: string;
  delta: ScoreDelta[];
  drivers: Driver[];
  unexplained: boolean;
  reasonFactors: { bureau: Bureau; model: string; factors: string[] }[];
  disclaimer: string;
}

interface RankedDriver {
  rank: number;
  driver: Driver;
}

function utilizationDriver(older: CreditSnapshot, newer: CreditSnapshot): RankedDriver | null {
  const before = utilization(older);
  const after = utilization(newer);
  if (!before.overall || !after.overall) return null;
  const change = round1(after.overall.percent - before.overall.percent);
  const crossed = before.overall.band !== after.overall.band;
  const magnitude = Math.abs(change);
  if (magnitude < 2 && !crossed) return null;

  const big = magnitude >= 15 || crossed;
  const evidence = [
    `Overall utilization went from ${before.overall.percent}% (${before.overall.band}) to ${after.overall.percent}% (${after.overall.band}).`,
    `Total revolving balance went from ${usd(before.overall.balance)} to ${usd(after.overall.balance)} on ${usd(after.overall.limit)} of limits.`,
  ];
  for (const card of after.cards) {
    const prev = before.cards.find((c) => c.id === card.id);
    if (prev && Math.abs(card.percent - prev.percent) >= 5) {
      evidence.push(`${card.creditor}: ${prev.percent}% -> ${card.percent}% (${usd(prev.balance)} -> ${usd(card.balance)}).`);
    }
  }
  return {
    rank: big ? 80 : 50,
    driver: {
      kind: "utilization",
      impact: big ? "high" : magnitude >= 5 ? "medium" : "low",
      direction: change > 0 ? "negative" : "positive",
      summary: `Credit card utilization ${change > 0 ? "rose" : "fell"} by ${magnitude} percentage points.`,
      evidence,
    },
  };
}

function lateKeys(snapshot: CreditSnapshot): Map<string, string> {
  const keys = new Map<string, string>();
  for (const t of snapshot.tradelines) {
    for (const { month, status } of latePayments(t)) {
      keys.set(`${t.id}:${month}:${status}`, `${t.creditor}: ${LATE_LABEL[status]} in ${month}`);
    }
  }
  return keys;
}

function derogatoryDriver(older: CreditSnapshot, newer: CreditSnapshot): RankedDriver | null {
  const evidence: string[] = [];
  const oldIds = new Set([...older.collections, ...older.publicRecords].map((x) => x.id));
  for (const c of newer.collections.filter((c) => !oldIds.has(c.id))) {
    evidence.push(`New collection from ${c.originalCreditor} (${usd(c.amount)}).`);
  }
  for (const r of newer.publicRecords.filter((r) => !oldIds.has(r.id))) {
    evidence.push(`New public record: ${PUBLIC_RECORD_LABEL[r.type]} filed ${r.filedOn}.`);
  }
  const oldStatus = new Map(older.tradelines.map((t) => [t.id, t.status]));
  for (const t of newer.tradelines) {
    const was = oldStatus.get(t.id);
    if (was !== t.status && (t.status === "charged_off" || t.status === "in_collections")) {
      evidence.push(
        was ? `${t.creditor} changed from ${was} to ${t.status}.` : `${t.creditor} newly appears as ${t.status}.`,
      );
    }
  }
  if (evidence.length === 0) return null;
  return {
    rank: 100,
    driver: {
      kind: "new_derogatory",
      impact: "high",
      direction: "negative",
      summary: "New collection, public record, or charge-off appeared on the report.",
      evidence,
    },
  };
}

function lateDriver(older: CreditSnapshot, newer: CreditSnapshot): RankedDriver | null {
  const before = lateKeys(older);
  const evidence = [...lateKeys(newer)].filter(([key]) => !before.has(key)).map(([, text]) => text);
  if (evidence.length === 0) return null;
  return {
    rank: 100,
    driver: {
      kind: "new_late_payment",
      impact: "high",
      direction: "negative",
      summary: "A new late payment appeared on the report.",
      evidence,
    },
  };
}

function inquiryDriver(older: CreditSnapshot, newer: CreditSnapshot): RankedDriver | null {
  const oldIds = new Set(older.inquiries.map((i) => i.id));
  const added = newer.inquiries.filter((i) => i.kind === "hard" && !oldIds.has(i.id));
  if (added.length === 0) return null;
  return {
    rank: 60,
    driver: {
      kind: "hard_inquiries",
      impact: added.length >= 3 ? "medium" : "low",
      direction: "negative",
      summary: `${added.length} new hard inquir${added.length === 1 ? "y" : "ies"} since the earlier report.`,
      evidence: added.map((i) => `${i.creditor} on ${i.date} (${i.bureau}).`),
    },
  };
}

function ageLine(older: CreditSnapshot, newer: CreditSnapshot): string[] {
  const before = accountAge(older, older.pulledOn);
  const after = accountAge(newer, newer.pulledOn);
  if (!before || !after) return [];
  return [`Average age of open accounts went from ${before.averageMonths} to ${after.averageMonths} months.`];
}

function accountDrivers(older: CreditSnapshot, newer: CreditSnapshot): RankedDriver[] {
  const drivers: RankedDriver[] = [];
  const oldById = new Map(older.tradelines.map((t) => [t.id, t]));
  const opened = newer.tradelines.filter((t) => !oldById.has(t.id) && t.status === "open");
  if (opened.length > 0) {
    drivers.push({
      rank: 40,
      driver: {
        kind: "accounts_opened",
        impact: "low",
        direction: "negative",
        summary: `${opened.length} new account${opened.length === 1 ? "" : "s"} opened, which lowers average account age.`,
        evidence: [...opened.map((t) => `${t.creditor} opened ${t.openedOn}.`), ...ageLine(older, newer)],
      },
    });
  }
  const closed = newer.tradelines.filter((t) => {
    const was = oldById.get(t.id);
    return was?.status === "open" && (t.status === "closed" || t.status === "paid_off");
  });
  if (closed.length > 0) {
    const lostLimit = closed
      .filter((t) => REVOLVING.has(t.type))
      .reduce((sum, t) => sum + (oldById.get(t.id)?.creditLimit ?? 0), 0);
    drivers.push({
      rank: 40,
      driver: {
        kind: "accounts_closed",
        impact: lostLimit > 0 ? "medium" : "low",
        direction: lostLimit > 0 ? "negative" : "neutral",
        summary: `${closed.length} account${closed.length === 1 ? "" : "s"} closed or paid off.`,
        evidence: [
          ...closed.map((t) => `${t.creditor} is now ${t.status}.`),
          ...(lostLimit > 0 ? [`${usd(lostLimit)} of credit limit no longer counts toward utilization.`] : []),
          ...ageLine(older, newer),
        ],
      },
    });
  }
  return drivers;
}

function installmentDriver(older: CreditSnapshot, newer: CreditSnapshot): RankedDriver | null {
  const total = (s: CreditSnapshot) =>
    s.tradelines.filter((t) => t.status === "open" && !REVOLVING.has(t.type)).reduce((sum, t) => sum + t.balance, 0);
  const before = total(older);
  const after = total(newer);
  if (before === 0 ? after === 0 : Math.abs(after - before) / before < 0.05) return null;
  return {
    rank: 20,
    driver: {
      kind: "installment_balances",
      impact: "low",
      direction: after < before ? "positive" : "negative",
      summary: "Installment loan balances changed.",
      evidence: [`Open installment balances went from ${usd(before)} to ${usd(after)}.`],
    },
  };
}

export function explainScoreChange(older: CreditSnapshot, newer: CreditSnapshot): ScoreChangeExplanation {
  const delta: ScoreDelta[] = [];
  for (const to of newer.scores) {
    const from = older.scores.find((s) => s.bureau === to.bureau && s.model === to.model);
    if (from) {
      delta.push({ bureau: to.bureau, model: to.model, from: from.score, to: to.score, change: to.score - from.score });
    }
  }

  const ranked = [
    lateDriver(older, newer),
    derogatoryDriver(older, newer),
    utilizationDriver(older, newer),
    inquiryDriver(older, newer),
    ...accountDrivers(older, newer),
    installmentDriver(older, newer),
  ]
    .flatMap((d) => (d ? [d] : []))
    .sort((a, b) => b.rank - a.rank);

  return {
    from: older.id,
    to: newer.id,
    delta,
    drivers: ranked.map((r) => r.driver),
    unexplained: ranked.length === 0,
    reasonFactors: newer.scores.map(({ bureau, model, factors }) => ({ bureau, model, factors })),
    disclaimer:
      "Drivers are a heuristic from differences in the report data, not the scoring model. Only the observed score change is numeric; the point impact of each driver is not known.",
  };
}
