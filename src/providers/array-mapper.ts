/**
 * ASSUMED SHAPE: verify against docs.array.com once partner access exists.
 *
 * Array's report payload contract is not public (docs are password-gated). The
 * raw schema below is a best-effort guess at a Credmo/TransUnion-style report,
 * kept deliberately permissive: every field is optional, unknown fields are
 * ignored, and entries that cannot be mapped are dropped rather than invented.
 * test/fixtures/array-sample.json is a hand-written assumed sample, NOT a
 * recorded response. This is the only file that knows the raw shape.
 */
import { z } from "zod";
import {
  BUREAUS,
  type Bureau,
  type Collection,
  type CreditSnapshot,
  type Inquiry,
  type PaymentStatus,
  type PublicRecord,
  type PublicRecordType,
  type ScoreReading,
  type Tradeline,
  type TradelineStatus,
  type TradelineType,
} from "../types.js";

const str = z.string().optional();
const num = z.number().optional();
const bureaus = z.array(z.string()).optional();

const rawReport = z.object({
  reportDate: str,
  scores: z
    .array(z.object({ bureau: str, model: str, score: num, min: num, max: num, factors: z.array(z.string()).optional() }))
    .optional(),
  tradelines: z
    .array(
      z.object({
        id: str,
        bureaus,
        creditor: str,
        accountType: str,
        status: str,
        openedDate: str,
        closedDate: str,
        balance: num,
        creditLimit: num,
        originalAmount: num,
        monthlyPayment: num,
        paymentHistory: z.array(z.object({ month: str, status: str })).optional(),
        authorizedUser: z.boolean().optional(),
        lastReported: str,
      }),
    )
    .optional(),
  inquiries: z.array(z.object({ id: str, bureau: str, creditor: str, date: str, type: str })).optional(),
  collections: z
    .array(
      z.object({ id: str, bureaus, agency: str, originalCreditor: str, amount: num, openedDate: str, status: str, medical: z.boolean().optional() }),
    )
    .optional(),
  publicRecords: z.array(z.object({ id: str, bureaus, type: str, filedDate: str, amount: num, status: str })).optional(),
});

const TYPES: Record<string, TradelineType> = {
  credit_card: "credit_card",
  auto_loan: "auto_loan",
  mortgage: "mortgage",
  student_loan: "student_loan",
  personal_loan: "personal_loan",
  retail_card: "retail_card",
  line_of_credit: "line_of_credit",
};
const STATUSES: TradelineStatus[] = ["open", "closed", "paid_off", "charged_off", "in_collections"];
const PAYMENT: PaymentStatus[] = ["ok", "30", "60", "90", "120", "chargeoff", "na"];
const RECORDS: PublicRecordType[] = ["bankruptcy_ch7", "bankruptcy_ch13", "civil_judgment", "tax_lien"];

const bureau = (v: string | undefined): Bureau | undefined => BUREAUS.find((b) => b === v?.toLowerCase());
const bureauList = (v: string[] | undefined): Bureau[] => (v ?? []).flatMap((b) => bureau(b) ?? []);
const pick = <T extends string>(allowed: readonly T[], v: string | undefined): T | undefined => allowed.find((a) => a === v);
const day = (v: string | undefined): string | undefined => (v && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : undefined);

function mapScores(raw: z.infer<typeof rawReport>["scores"]): ScoreReading[] {
  return (raw ?? []).flatMap((s) => {
    const b = bureau(s.bureau);
    if (!b || s.score === undefined) return [];
    return [{ bureau: b, model: s.model ?? "unknown", score: s.score, range: { min: s.min ?? 300, max: s.max ?? 850 }, factors: s.factors ?? [] }];
  });
}

function mapTradelines(raw: z.infer<typeof rawReport>["tradelines"], fallbackDate: string): Tradeline[] {
  return (raw ?? []).flatMap((t, i) => {
    const type = TYPES[t.accountType ?? ""];
    const status = pick(STATUSES, t.status);
    const openedOn = day(t.openedDate);
    if (!type || !status || !openedOn) return [];
    const closedOn = day(t.closedDate);
    return [
      {
        id: t.id ?? `tl-${i}`,
        bureau: bureauList(t.bureaus),
        creditor: t.creditor ?? "Unknown creditor",
        type,
        status,
        openedOn,
        ...(closedOn ? { closedOn } : {}),
        balance: t.balance ?? 0,
        ...(t.creditLimit !== undefined ? { creditLimit: t.creditLimit } : {}),
        ...(t.originalAmount !== undefined ? { originalAmount: t.originalAmount } : {}),
        ...(t.monthlyPayment !== undefined ? { monthlyPayment: t.monthlyPayment } : {}),
        paymentHistory: (t.paymentHistory ?? []).flatMap((p) => {
          const month = p.month?.slice(0, 7);
          const s = pick(PAYMENT, p.status);
          return month && s ? [{ month, status: s }] : [];
        }),
        isAuthorizedUser: t.authorizedUser ?? false,
        lastReportedOn: day(t.lastReported) ?? fallbackDate,
      },
    ];
  });
}

function mapInquiries(raw: z.infer<typeof rawReport>["inquiries"]): Inquiry[] {
  return (raw ?? []).flatMap((q, i) => {
    const b = bureau(q.bureau);
    const date = day(q.date);
    if (!b || !date) return [];
    return [{ id: q.id ?? `inq-${i}`, bureau: b, creditor: q.creditor ?? "Unknown creditor", date, kind: q.type === "soft" ? "soft" : "hard" }];
  });
}

function mapCollections(raw: z.infer<typeof rawReport>["collections"]): Collection[] {
  return (raw ?? []).flatMap((c, i) => {
    const openedOn = day(c.openedDate);
    if (!openedOn) return [];
    const status = c.status === "paid" || c.status === "settled" ? c.status : "unpaid";
    return [
      {
        id: c.id ?? `col-${i}`,
        bureau: bureauList(c.bureaus),
        agency: c.agency ?? "Unknown agency",
        originalCreditor: c.originalCreditor ?? "Unknown creditor",
        amount: c.amount ?? 0,
        openedOn,
        status,
        medicalDebt: c.medical ?? false,
      },
    ];
  });
}

function mapPublicRecords(raw: z.infer<typeof rawReport>["publicRecords"]): PublicRecord[] {
  return (raw ?? []).flatMap((r, i) => {
    const type = pick(RECORDS, r.type);
    const filedOn = day(r.filedDate);
    if (!type || !filedOn) return [];
    return [{ id: r.id ?? `pr-${i}`, bureau: bureauList(r.bureaus), type, filedOn, ...(r.amount !== undefined ? { amount: r.amount } : {}), status: r.status ?? "unknown" }];
  });
}

/** Throws a ZodError when the payload is not even an object of the assumed outline. */
export function mapArrayReport(payload: unknown, snapshotId: string, fallbackDate: string): CreditSnapshot {
  const raw = rawReport.parse(payload);
  const pulledOn = day(raw.reportDate) ?? fallbackDate;
  return {
    id: snapshotId,
    pulledOn,
    scores: mapScores(raw.scores),
    tradelines: mapTradelines(raw.tradelines, pulledOn),
    inquiries: mapInquiries(raw.inquiries),
    collections: mapCollections(raw.collections),
    publicRecords: mapPublicRecords(raw.publicRecords),
  };
}
