import type { CreditSnapshot, SnapshotInfo } from "../types.js";

export const EXAMPLE_NOTICE = "EXAMPLE DATA: fictional fixture, not a real person's credit report";

export interface CreditProvider {
  readonly name: string;
  readonly isExample: boolean;
  /** Newest first. */
  listSnapshots(): Promise<SnapshotInfo[]>;
  /** Defaults to the latest snapshot. Throws NotFoundError for an unknown id. */
  getSnapshot(id?: string): Promise<CreditSnapshot>;
}
