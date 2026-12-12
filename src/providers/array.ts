/**
 * NEEDS PARTNER CREDENTIALS. Read-only adapter for Array (array.com).
 * Only GET {base}/report/v2 is ever issued; the operator pre-orders the report
 * and supplies its reportKey/displayToken. See array-mapper.ts for the
 * assumed (unverified) payload shape.
 */
import { createHash } from "node:crypto";
import { NotFoundError, type CreditSnapshot, type SnapshotInfo } from "../types.js";
import { mapArrayReport } from "./array-mapper.js";
import type { CreditProvider } from "./provider.js";

export const ARRAY_BASE_URLS = {
  sandbox: "https://sandbox.array.io/api",
  production: "https://array.io/api",
} as const;

export const TIMEOUT_MS = 15_000;

export interface ArrayConfig {
  baseUrl: string;
  clientToken: string;
  userToken?: string;
  reportKey: string;
  displayToken: string;
}

/** Errors carry only a short reason: never tokens, URLs or response bodies. */
export class ArrayError extends Error {
  override readonly name = "ArrayError";
}

const REQUIRED = ["ARRAY_CLIENT_TOKEN", "ARRAY_REPORT_KEY", "ARRAY_DISPLAY_TOKEN"] as const;

export function fromEnv(env: Record<string, string | undefined> = process.env): ArrayConfig {
  const missing = REQUIRED.filter((k) => !env[k]);
  if (missing.length > 0) {
    throw new Error(`CREDITWIRE_PROVIDER=array requires these environment variables: ${missing.join(", ")}`);
  }
  const mode = env["ARRAY_ENV"] ?? "sandbox";
  if (mode !== "sandbox" && mode !== "production") throw new Error(`Invalid ARRAY_ENV "${mode}" (use sandbox or production)`);
  const userToken = env["ARRAY_USER_TOKEN"];
  return {
    baseUrl: (env["ARRAY_BASE_URL"] || ARRAY_BASE_URLS[mode]).replace(/\/+$/, ""),
    clientToken: env["ARRAY_CLIENT_TOKEN"] ?? "",
    ...(userToken ? { userToken } : {}),
    reportKey: env["ARRAY_REPORT_KEY"] ?? "",
    displayToken: env["ARRAY_DISPLAY_TOKEN"] ?? "",
  };
}

export class ArrayProvider implements CreditProvider {
  readonly name = "array";
  readonly isExample = false;
  readonly #config: ArrayConfig;
  readonly #fetch: typeof fetch;
  readonly #now: () => Date;
  readonly #snapshotId: string;

  constructor(config: ArrayConfig, options: { fetch?: typeof fetch; now?: () => Date } = {}) {
    this.#config = config;
    this.#fetch = options.fetch ?? fetch;
    this.#now = options.now ?? (() => new Date());
    this.#snapshotId = `array-${createHash("sha256").update(config.reportKey).digest("hex").slice(0, 12)}`;
  }

  async listSnapshots(): Promise<SnapshotInfo[]> {
    const { id, pulledOn } = await this.getSnapshot();
    return [{ id, pulledOn }];
  }

  async getSnapshot(id?: string): Promise<CreditSnapshot> {
    if (id !== undefined && id !== this.#snapshotId) throw new NotFoundError(`Unknown snapshot "${id}"`);
    const body = await this.#get();
    try {
      return mapArrayReport(body, this.#snapshotId, this.#now().toISOString().slice(0, 10));
    } catch {
      throw new ArrayError("Array returned a report in an unexpected format");
    }
  }

  async #get(): Promise<unknown> {
    const { baseUrl, clientToken, userToken, reportKey, displayToken } = this.#config;
    const url = `${baseUrl}/report/v2?${new URLSearchParams({ reportKey, displayToken })}`;
    const headers: Record<string, string> = { accept: "application/json", "x-credmo-client-token": clientToken };
    if (userToken) headers["x-credmo-user-token"] = userToken;
    let response: Response;
    try {
      response = await this.#fetch(url, { method: "GET", headers, redirect: "error", signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch (error) {
      const timedOut = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
      throw new ArrayError(timedOut ? `Array request timed out after ${TIMEOUT_MS / 1000}s` : "Array request failed (network error)");
    }
    if (!response.ok) throw new ArrayError(`Array request failed with HTTP ${response.status}`);
    try {
      return await response.json();
    } catch {
      throw new ArrayError("Array returned a non-JSON response");
    }
  }
}
