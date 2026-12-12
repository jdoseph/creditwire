export type Bureau = "equifax" | "experian" | "transunion";

export const BUREAUS: readonly Bureau[] = ["equifax", "experian", "transunion"];

export interface ScoreReading {
  bureau: Bureau;
  model: string;
  score: number;
  range: { min: number; max: number };
  factors: string[];
}

export type TradelineType =
  | "credit_card"
  | "auto_loan"
  | "mortgage"
  | "student_loan"
  | "personal_loan"
  | "retail_card"
  | "line_of_credit";

export type TradelineStatus = "open" | "closed" | "paid_off" | "charged_off" | "in_collections";

export type PaymentStatus = "ok" | "30" | "60" | "90" | "120" | "chargeoff" | "na";

export interface PaymentMonth {
  month: string;
  status: PaymentStatus;
}

export interface Tradeline {
  id: string;
  bureau: Bureau[];
  creditor: string;
  type: TradelineType;
  status: TradelineStatus;
  openedOn: string;
  closedOn?: string;
  balance: number;
  creditLimit?: number;
  originalAmount?: number;
  monthlyPayment?: number;
  paymentHistory: PaymentMonth[];
  isAuthorizedUser: boolean;
  lastReportedOn: string;
}

export interface Inquiry {
  id: string;
  bureau: Bureau;
  creditor: string;
  date: string;
  kind: "hard" | "soft";
}

export interface Collection {
  id: string;
  bureau: Bureau[];
  agency: string;
  originalCreditor: string;
  amount: number;
  openedOn: string;
  status: "unpaid" | "paid" | "settled";
  medicalDebt: boolean;
}

export type PublicRecordType = "bankruptcy_ch7" | "bankruptcy_ch13" | "civil_judgment" | "tax_lien";

export interface PublicRecord {
  id: string;
  bureau: Bureau[];
  type: PublicRecordType;
  filedOn: string;
  amount?: number;
  status: string;
}

export interface CreditSnapshot {
  id: string;
  pulledOn: string;
  scores: ScoreReading[];
  tradelines: Tradeline[];
  inquiries: Inquiry[];
  collections: Collection[];
  publicRecords: PublicRecord[];
}

export interface SnapshotInfo {
  id: string;
  pulledOn: string;
}

export class NotFoundError extends Error {
  override readonly name = "NotFoundError";
}
