import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export interface TokenRecord {
  id: string;
  label: string;
  hash: string;
  createdAt: string;
  lastUsedAt?: string;
  revokedAt?: string;
}

const LAST_USED_GRANULARITY_MS = 60_000;

export function resolveHome(override?: string): string {
  return override ?? process.env["CREDITWIRE_HOME"] ?? join(homedir(), ".creditwire");
}

function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export class TokenStore {
  private readonly file: string;

  constructor(home: string, private readonly now: () => Date = () => new Date()) {
    this.file = join(home, "tokens.json");
  }

  create(label: string): { id: string; token: string } {
    const token = "cw_" + randomBytes(32).toString("base64url");
    const id = randomBytes(4).toString("hex");
    const records = this.read();
    records.push({ id, label, hash: hashToken(token), createdAt: this.now().toISOString() });
    this.write(records);
    return { id, token };
  }

  list(): Omit<TokenRecord, "hash">[] {
    return this.read().map(({ hash: _hash, ...rest }) => rest);
  }

  revoke(idOrPrefix: string): string {
    if (idOrPrefix.length === 0) throw new Error("Token id is required");
    const records = this.read();
    const matches = records.filter((r) => r.id.startsWith(idOrPrefix));
    const [match] = matches;
    if (!match) throw new Error(`No token matches "${idOrPrefix}"`);
    if (matches.length > 1) throw new Error(`"${idOrPrefix}" matches ${matches.length} tokens; use a longer prefix`);
    match.revokedAt ??= this.now().toISOString();
    this.write(records);
    return match.id;
  }

  verify(token: string): boolean {
    const presented = Buffer.from(hashToken(token), "hex");
    const records = this.read();
    let found: TokenRecord | undefined;
    for (const record of records) {
      const stored = Buffer.from(typeof record.hash === "string" ? record.hash : "", "hex");
      if (stored.length !== presented.length) continue;
      if (timingSafeEqual(presented, stored) && !record.revokedAt) found = record;
    }
    if (!found) return false;
    const now = this.now();
    const last = found.lastUsedAt ? Date.parse(found.lastUsedAt) : 0;
    if (now.getTime() - last >= LAST_USED_GRANULARITY_MS) {
      // Re-read just before writing so a concurrent revoke is never undone.
      const fresh = this.read();
      const target = fresh.find((r) => r.id === found.id);
      if (target && !target.revokedAt) {
        target.lastUsedAt = now.toISOString();
        this.write(fresh);
      }
    }
    return true;
  }

  private read(): TokenRecord[] {
    if (!existsSync(this.file)) return [];
    const parsed: unknown = JSON.parse(readFileSync(this.file, "utf8"));
    if (!Array.isArray(parsed)) throw new Error(`Corrupt token store: ${this.file}`);
    return parsed as TokenRecord[];
  }

  private write(records: TokenRecord[]): void {
    mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 });
    const tmp = `${this.file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(records, null, 2), { mode: 0o600 });
    chmodSync(tmp, 0o600);
    renameSync(tmp, this.file);
  }
}
