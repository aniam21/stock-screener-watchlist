import type { Candle, Quote } from "./types";

/**
 * Server-side market data from Yahoo Finance's chart API (includePrePost for
 * extended hours). Quotes may be delayed depending on the exchange/feed;
 * the UI labels them as such. In-memory cache with short TTLs.
 */

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131 Safari/537.36";
const cache = new Map<string, { at: number; data: unknown }>();

async function cached<T>(key: string, ttlMs: number, fn: () => Promise<T>): Promise<T> {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < ttlMs) return hit.data as T;
  const data = await fn();
  cache.set(key, { at: Date.now(), data });
  return data;
}

interface YahooResult {
  meta: Record<string, any>;
  timestamp?: number[];
  indicators: { quote: { open: (number | null)[]; high: (number | null)[]; low: (number | null)[]; close: (number | null)[]; volume: (number | null)[] }[] };
}

async function yahooChart(ticker: string, range: string, interval: string, prePost: boolean): Promise<YahooResult> {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ticker)}?range=${range}&interval=${interval}&includePrePost=${prePost}`;
  const res = await fetch(url, { headers: { "User-Agent": UA, Accept: "application/json" }, signal: AbortSignal.timeout(12000) });
  if (!res.ok) throw new Error(`Market data unavailable for ${ticker} (${res.status})`);
  const json = await res.json();
  const result = json?.chart?.result?.[0];
  if (!result) throw new Error(`Unknown ticker ${ticker}`);
  return result as YahooResult;
}

/** Minutes since midnight in America/New_York for a unix-seconds timestamp. */
function etMinutes(tSec: number): { mins: number; weekday: number; dateKey: string } {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York", hour12: false,
    year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", weekday: "short",
  }).formatToParts(new Date(tSec * 1000));
  const get = (k: string) => parts.find((p) => p.type === k)?.value ?? "";
  const weekday = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(get("weekday"));
  return {
    mins: (Number(get("hour")) % 24) * 60 + Number(get("minute")),
    weekday,
    dateKey: `${get("year")}-${get("month")}-${get("day")}`,
  };
}

export function sessionAt(tSec: number): Quote["session"] {
  const { mins, weekday } = etMinutes(tSec);
  if (weekday === 0 || weekday === 6) return "closed";
  if (mins >= 4 * 60 && mins < 9 * 60 + 30) return "premarket";
  if (mins >= 9 * 60 + 30 && mins < 16 * 60) return "regular";
  if (mins >= 16 * 60 && mins < 20 * 60) return "after-hours";
  return "overnight";
}

function isExtendedBar(tSec: number): boolean {
  const { mins } = etMinutes(tSec);
  return mins < 9 * 60 + 30 || mins >= 16 * 60;
}

function toCandles(r: YahooResult): Candle[] {
  const ts = r.timestamp ?? [];
  const q = r.indicators.quote[0];
  const out: Candle[] = [];
  for (let i = 0; i < ts.length; i++) {
    const c = q.close[i];
    if (c == null) continue;
    out.push({
      t: ts[i], o: q.open[i] ?? c, h: q.high[i] ?? c, l: q.low[i] ?? c, c,
      v: q.volume[i] ?? 0, ext: isExtendedBar(ts[i]),
    });
  }
  return out;
}

export async function getQuote(ticker: string): Promise<Quote> {
  return cached(`quote:${ticker}`, 30_000, async () => {
    const r = await yahooChart(ticker, "5d", "15m", true);
    const m = r.meta;
    const candles = toCandles(r);
    const price = Number(m.regularMarketPrice);
    const previousClose = Number(m.previousClose ?? m.chartPreviousClose ?? price);
    const nowSec = Math.floor(Date.now() / 1000);
    const session = sessionAt(nowSec);
    const last = candles[candles.length - 1];

    // Extended-hours price is DISPLAY ONLY: portfolio totals, earnings and
    // alerts always use the regular-session price above.
    let extended: Quote["extended"] = null;
    if (session !== "regular" && session !== "closed" && last && last.ext && nowSec - last.t < 6 * 3600) {
      const change = last.c - price;
      extended = {
        price: last.c, change, changePct: price ? (change / price) * 100 : 0,
        session, lastBarTime: last.t * 1000,
      };
    }

    // Sparkline: most recent ET trading day's bars (incl. extended, flagged).
    const lastDay = last ? etMinutes(last.t).dateKey : "";
    const spark = candles.filter((c) => etMinutes(c.t).dateKey === lastDay);
    const sparkline = (spark.length >= 2 ? spark : candles.slice(-26)).map((c) => ({ t: c.t, c: c.c, ext: c.ext }));

    return {
      ticker,
      name: m.longName ?? m.shortName ?? ticker,
      price, previousClose,
      change: price - previousClose,
      changePct: previousClose ? ((price - previousClose) / previousClose) * 100 : 0,
      dayHigh: m.regularMarketDayHigh ?? null,
      dayLow: m.regularMarketDayLow ?? null,
      fiftyTwoWeekHigh: m.fiftyTwoWeekHigh ?? null,
      fiftyTwoWeekLow: m.fiftyTwoWeekLow ?? null,
      marketTime: Number(m.regularMarketTime ?? nowSec) * 1000,
      session, extended, sparkline,
    };
  });
}

export const TIMEFRAMES = ["15m", "30m", "1h", "4h", "1D", "1W", "1M"] as const;
export type Timeframe = (typeof TIMEFRAMES)[number];

const TF_PARAMS: Record<Timeframe, { range: string; interval: string; prePost: boolean }> = {
  "15m": { range: "5d", interval: "15m", prePost: true },
  "30m": { range: "1mo", interval: "30m", prePost: true },
  "1h": { range: "3mo", interval: "60m", prePost: true },
  "4h": { range: "6mo", interval: "60m", prePost: true }, // aggregated to 4h below
  "1D": { range: "5y", interval: "1d", prePost: false },
  "1W": { range: "max", interval: "1wk", prePost: false },
  "1M": { range: "max", interval: "1mo", prePost: false },
};

export async function getCandles(ticker: string, tf: Timeframe): Promise<Candle[]> {
  return cached(`candles:${ticker}:${tf}`, 60_000, async () => {
    const p = TF_PARAMS[tf];
    const r = await yahooChart(ticker, p.range, p.interval, p.prePost);
    let candles = toCandles(r);
    if (tf === "4h") candles = aggregate(candles, 4 * 3600);
    if (tf === "1D" || tf === "1W" || tf === "1M") candles = candles.map((c) => ({ ...c, ext: false }));
    return candles;
  });
}

function aggregate(candles: Candle[], bucketSec: number): Candle[] {
  const out: Candle[] = [];
  for (const c of candles) {
    const bucket = Math.floor(c.t / bucketSec) * bucketSec;
    const last = out[out.length - 1];
    if (last && last.t === bucket) {
      last.h = Math.max(last.h, c.h); last.l = Math.min(last.l, c.l);
      last.c = c.c; last.v += c.v; last.ext = last.ext || c.ext;
    } else {
      out.push({ ...c, t: bucket });
    }
  }
  return out;
}

/** Daily closes for portfolio value history (today's share counts at past closes). */
export async function getDailyCloses(ticker: string, range = "6mo"): Promise<{ t: number; c: number }[]> {
  return cached(`closes:${ticker}:${range}`, 3600_000, async () => {
    const r = await yahooChart(ticker, range, "1d", false);
    return toCandles(r).map((c) => ({ t: c.t, c: c.c }));
  });
}
