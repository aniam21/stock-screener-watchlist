/**
 * Analyst ratings, news and earnings, fetched server-side with TTL caching.
 *
 * Verified from the build environment (2026-12-22):
 * - TradingView scanner: works — consensus score, avg/high/low/median price
 *   target, next earnings date.
 * - Zacks quote feed: works — Zacks Rank (e.g. "2 - Buy"), expected reporting date.
 * - StockAnalysis / MarketBeat / TipRanks: bot-blocked (Cloudflare/403) from
 *   datacenter IPs. We still attempt them and degrade gracefully to
 *   "unavailable" + a source link, so they light up automatically if the
 *   deployment IP is allowed. Disagreements are shown side by side.
 * - News: Yahoo Finance RSS per ticker.
 * Individual analyst rating actions were not reliably fetchable from any
 * free source, so they are not shown rather than fabricated.
 */

import { labelForScore, overallDirection, scoreForLabel, type OverallDirection } from "./analystScore";

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131 Safari/537.36";
const cache = new Map<string, { at: number; data: unknown }>();
async function cached<T>(key: string, ttlMs: number, fn: () => Promise<T>): Promise<T> {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < ttlMs) return hit.data as T;
  const data = await fn();
  cache.set(key, { at: Date.now(), data });
  return data;
}

export interface AnalystSource {
  source: string;
  url: string;
  available: boolean;
  consensus: string | null;
  /** Direction score -1 (Strong Sell) .. +1 (Strong Buy), null if unknown. */
  score: number | null;
  avgTarget: number | null;
  highTarget: number | null;
  lowTarget: number | null;
  note: string | null;
}
export interface Insights {
  ticker: string;
  sources: AnalystSource[];
  overall: OverallDirection | null;
  earnings: { date: number; source: string; url: string }[];
  news: { title: string; link: string; publishedAt: number | null; source: string }[];
  fetchedAt: number;
}

async function tradingView(ticker: string): Promise<{ src: AnalystSource; earnings: Insights["earnings"] }> {
  const url = `https://www.tradingview.com/symbols/${ticker}/forecast/`;
  const base: AnalystSource = { source: "TradingView", url, available: false, consensus: null, score: null, avgTarget: null, highTarget: null, lowTarget: null, note: null };
  try {
    const res = await fetch("https://scanner.tradingview.com/america/scan", {
      method: "POST",
      headers: { "User-Agent": UA, "Content-Type": "application/json" },
      body: JSON.stringify({
        symbols: { tickers: [`NASDAQ:${ticker}`, `NYSE:${ticker}`, `AMEX:${ticker}`] },
        columns: ["close", "Recommend.All", "price_target_average", "price_target_high", "price_target_low", "price_target_median", "earnings_release_next_date"],
      }),
      signal: AbortSignal.timeout(12000),
    });
    if (!res.ok) throw new Error(String(res.status));
    const json = await res.json();
    const row = json?.data?.[0]?.d;
    if (!row) return { src: { ...base, note: "No analyst coverage found" }, earnings: [] };
    const [, score, avg, high, low, , earnTs] = row as (number | null)[];
    const earnings = earnTs ? [{ date: earnTs * 1000, source: "TradingView", url }] : [];
    return {
      src: {
        ...base, available: avg != null || score != null,
        consensus: score != null ? labelForScore(score) : null,
        score: score != null ? Math.max(-1, Math.min(1, score)) : null,
        avgTarget: avg ?? null, highTarget: high ?? null, lowTarget: low ?? null,
        note: score != null ? `Technical+analyst score ${score.toFixed(2)} (−1…+1)` : null,
      },
      earnings,
    };
  } catch {
    return { src: { ...base, note: "Unavailable right now" }, earnings: [] };
  }
}

async function zacks(ticker: string): Promise<{ src: AnalystSource; earnings: Insights["earnings"] }> {
  const url = `https://www.zacks.com/stock/quote/${ticker}`;
  const base: AnalystSource = { source: "Zacks", url, available: false, consensus: null, score: null, avgTarget: null, highTarget: null, lowTarget: null, note: null };
  try {
    const res = await fetch(`https://quote-feed.zacks.com/index?t=${encodeURIComponent(ticker)}`, {
      headers: { "User-Agent": UA }, signal: AbortSignal.timeout(12000),
    });
    if (!res.ok) throw new Error(String(res.status));
    const json = await res.json();
    const d = json?.[ticker];
    if (!d) return { src: { ...base, note: "No coverage found" }, earnings: [] };
    const rank = d.zacks_rank ? Number(d.zacks_rank) : null;
    const earnings = d.expected_reporting_date
      ? [{ date: Number(d.expected_reporting_date) * 1000, source: "Zacks (expected)", url }]
      : [];
    return {
      src: {
        ...base, available: rank != null,
        consensus: d.zacks_rank_text || null,
        score: rank != null ? ({ 1: 1, 2: 0.5, 3: 0, 4: -0.5, 5: -1 } as Record<number, number>)[rank] ?? scoreForLabel(d.zacks_rank_text) : scoreForLabel(d.zacks_rank_text),
        note: rank != null ? `Zacks Rank #${rank}` : null,
      },
      earnings,
    };
  } catch {
    return { src: { ...base, note: "Unavailable right now" }, earnings: [] };
  }
}

/** Attempt a bot-protected source; parse a consensus/target if the page is served. */
async function attemptedSource(source: string, url: string): Promise<AnalystSource> {
  const base: AnalystSource = { source, url, available: false, consensus: null, score: null, avgTarget: null, highTarget: null, lowTarget: null, note: "Blocked for automated fetch — open the source link" };
  try {
    const res = await fetch(url, { headers: { "User-Agent": UA, Accept: "text/html" }, signal: AbortSignal.timeout(10000) });
    if (!res.ok) return base;
    const html = await res.text();
    if (/just a moment|cloudflare|are you a robot|captcha/i.test(html.slice(0, 4000))) return base;
    const text = html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    const consensus = text.match(/\b(Strong Buy|Moderate Buy|Buy|Hold|Neutral|Moderate Sell|Strong Sell|Sell)\b/)?.[1] ?? null;
    const target = text.match(/(?:average|consensus|mean)[^$]{0,60}\$\s?([\d,]+\.\d{2})/i)?.[1];
    if (!consensus && !target) return { ...base, note: "Fetched, but no consensus could be parsed — open the source link" };
    return { ...base, available: true, consensus, score: scoreForLabel(consensus), avgTarget: target ? Number(target.replace(/,/g, "")) : null, note: null };
  } catch {
    return base;
  }
}

async function news(ticker: string): Promise<Insights["news"]> {
  try {
    const res = await fetch(
      `https://feeds.finance.yahoo.com/rss/2.0/headline?s=${encodeURIComponent(ticker)}&region=US&lang=en-US`,
      { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(12000) }
    );
    if (!res.ok) return [];
    const xml = await res.text();
    const items = [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].slice(0, 8);
    const pick = (s: string, tag: string) =>
      s.match(new RegExp(`<${tag}>(?:<!\\[CDATA\\[)?([\\s\\S]*?)(?:\\]\\]>)?</${tag}>`))?.[1]?.trim() ?? "";
    return items.map((m) => ({
      title: pick(m[1], "title").replace(/&amp;/g, "&").replace(/&#39;/g, "'").replace(/&quot;/g, '"'),
      link: pick(m[1], "link"),
      publishedAt: pick(m[1], "pubDate") ? Date.parse(pick(m[1], "pubDate")) : null,
      source: "Yahoo Finance",
    })).filter((n) => n.title && n.link);
  } catch {
    return [];
  }
}

export async function getInsights(ticker: string): Promise<Insights> {
  return cached(`insights:${ticker}`, 6 * 3600_000, async () => {
    const [tv, zk, sa, mb, tr, nw] = await Promise.all([
      tradingView(ticker),
      zacks(ticker),
      attemptedSource("StockAnalysis", `https://stockanalysis.com/stocks/${ticker}/forecast/`),
      attemptedSource("MarketBeat", `https://www.marketbeat.com/stocks/NASDAQ/${ticker}/price-target/`),
      attemptedSource("TipRanks", `https://www.tipranks.com/stocks/${ticker.toLowerCase()}/forecast`),
      news(ticker),
    ]);
    const sources = [tv.src, zk.src, sa, mb, tr];
    return {
      ticker,
      sources,
      overall: overallDirection(sources),
      earnings: [...tv.earnings, ...zk.earnings],
      news: nw,
      fetchedAt: Date.now(),
    };
  });
}
