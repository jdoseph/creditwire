const MS_PER_DAY = 86_400_000;

function parse(iso: string): { y: number; m: number; d: number } {
  const [y = 0, m = 1, d = 1] = iso.slice(0, 10).split("-").map(Number);
  return { y, m: m - 1, d };
}

export function toISO(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export function addDays(iso: string, days: number): string {
  const { y, m, d } = parse(iso);
  return toISO(new Date(Date.UTC(y, m, d) + days * MS_PER_DAY));
}

export function addMonths(iso: string, months: number): string {
  const { y, m, d } = parse(iso);
  const lastDay = new Date(Date.UTC(y, m + months + 1, 0)).getUTCDate();
  return toISO(new Date(Date.UTC(y, m + months, Math.min(d, lastDay))));
}

/** Whole months elapsed from `from` to `to` (negative if `to` is earlier). */
export function monthsBetween(from: string, to: string): number {
  if (to < from) return -monthsBetween(to, from);
  const a = parse(from);
  const b = parse(to);
  const months = (b.y - a.y) * 12 + (b.m - a.m);
  return b.d < a.d ? months - 1 : months;
}

export function monthKey(iso: string): string {
  return iso.slice(0, 7);
}
