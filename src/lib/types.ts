export interface Holding { ticker: string; shares: number; avgCost: number | null }
export interface Alert {
  id: number; ticker: string; direction: "above" | "below"; price: number;
  triggeredAt: number | null; createdAt: number;
}
export interface UserData { watchlist: string[]; holdings: Holding[]; alerts: Alert[] }

export interface ExtendedPrice {
  price: number; change: number; changePct: number;
  session: "premarket" | "after-hours" | "overnight"; lastBarTime: number;
}
export interface Quote {
  ticker: string; name: string; price: number; previousClose: number;
  change: number; changePct: number; dayHigh: number | null; dayLow: number | null;
  fiftyTwoWeekHigh: number | null; fiftyTwoWeekLow: number | null;
  marketTime: number; session: "premarket" | "regular" | "after-hours" | "overnight" | "closed";
  extended: ExtendedPrice | null;
  sparkline: { t: number; c: number; ext: boolean }[];
}
export interface Candle { t: number; o: number; h: number; l: number; c: number; v: number; ext: boolean }

export const TICKER_RE = /^[A-Z][A-Z0-9.\-]{0,9}$/;
export function validTicker(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const t = raw.trim().toUpperCase();
  return TICKER_RE.test(t) ? t : null;
}
