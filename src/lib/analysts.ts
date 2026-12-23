/**
 * Analyst ratings, news and earnings, fetched server-side with TTL caching.
 *
 * Verified from the build environment (2026-12-22):
 * - TradingView scanner: works — consensus score, avg/high/low/median price
 *   target, next earnings date.
 * - Zacks quote feed: works — Zacks Rank (e.g. "2 - Buy"), expected reporting date.
 * - StockAnalysis forecast page: works from here (re-probed 2026-12-23) —
 *   S&P Global consensus, avg/low/high targets, "price targets last
 *   updated" date, and a Latest Forecasts table of individual dated
 *   analyst actions (analyst, firm, rating, action, target, date).
 * - MarketBeat / TipRanks: bot-blocked (403 / connection reset). We still
 *   attempt them and degrade gracefully to "unavailable" + a source link.
 * - Dates: Zacks feed carries an "updated" timestamp; TradingView scanner
 *   publishes no rating date, so its card is labelled date-not-published
 *   and sorts last. Dates are never invented.
 * - News: Yahoo Finance RSS per ticker.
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
  /** When the source says this rating/target was posted or last updated (ms), null if it publishes no date. */
  postedAt: number | null;
  /** What postedAt means for this source, e.g. "Price targets last updated". */
  dateLabel: string | null;
}
export interface AnalystAction {
  analyst: string;
  firm: string;
  rating: string;
  score: number | null;
  action: string | null;
  target: number | null;
  prevTarget: number | null;
  /** Date the rating was posted (ms). */
  date: number;
  source: string;
  url: string;
}
export interface Insights {
  ticker: string;
  sources: AnalystSource[];
  /** Individual dated rating actions, newest first. */
  actions: AnalystAction[];
  overall: OverallDirection | null;
  earnings: { date: number; source: string; url: string }[];
  news: { title: string; link: string; publishedAt: number | null; source: string }[];
  fetchedAt: number;
}

async function tradingView(ticker: string): Promise<{ src: AnalystSource; earnings: Insights["earnings"] }> {
  const url = `https://www.tradingview.com/symbols/${ticker}/forecast/`;
  const base: AnalystSource = { source: "TradingView", url, available: false, consensus: null, score: null, avgTarget: null, highTarget: null, lowTarget: null, note: null, postedAt: null, dateLabel: null };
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
  const base: AnalystSource = { source: "Zacks", url, available: false, consensus: null, score: null, avgTarget: null, highTarget: null, lowTarget: null, note: null, postedAt: null, dateLabel: null };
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
        postedAt: d.updated && !Number.isNaN(Date.parse(d.updated)) ? Date.parse(d.updated) : null,
        dateLabel: d.updated ? "Feed updated" : null,
      },
      earnings,
    };
  } catch {
    return { src: { ...base, note: "Unavailable right now" }, earnings: [] };
  }
}


const MONTHS: Record<string, number> = { Jan: 0, Feb: 1, Mar: 2, Apr: 3, May: 4, Jun: 5, Jul: 6, Aug: 7, Sep: 8, Oct: 9, Nov: 10, Dec: 11 };
function parseDateLabel(s: string): number | null {
  const m = s.match(/(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]* (\d{1,2}), (\d{4})/);
  if (!m) return null;
  return Date.UTC(Number(m[3]), MONTHS[m[1]], Number(m[2]));
}
const unescapeHtml = (s: string) =>
  s.replace(/&amp;/g, "&").replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/&nbsp;/g, " ").trim();

/** StockAnalysis forecast page: consensus + targets + dated individual actions. */
async function stockAnalysis(ticker: string): Promise<{ src: AnalystSource; actions: AnalystAction[] }> {
  const url = `https://stockanalysis.com/stocks/${ticker.toLowerCase()}/forecast/`;
  const base: AnalystSource = { source: "StockAnalysis", url, available: false, consensus: null, score: null, avgTarget: null, highTarget: null, lowTarget: null, note: "Blocked for automated fetch — open the source link", postedAt: null, dateLabel: null };
  try {
    const res = await fetch(url, { headers: { "User-Agent": UA, Accept: "text/html" }, signal: AbortSignal.timeout(12000) });
    if (!res.ok) return { src: base, actions: [] };
    const html = await res.text();
    if (/just a moment|cloudflare|are you a robot|captcha/i.test(html.slice(0, 4000))) return { src: base, actions: [] };

    const consensus = html.match(/consensus rating of "([^"]+)"/)?.[1] ?? null;
    const avg = html.match(/average price target of \$([\d,]+(?:\.\d+)?)/)?.[1];
    const low = html.match(/lowest is \$([\d,]+(?:\.\d+)?)/)?.[1];
    const high = html.match(/highest is \$([\d,]+(?:\.\d+)?)/)?.[1];
    const analysts = html.match(/According to (\d+) analysts/)?.[1];
    const targetsUpdated = html.match(/Price targets were last updated on ([A-Z][a-z]{2} \d{1,2}, \d{4})/)?.[1];
    const pageUpdated = html.match(/Last updated:(?:<!--[^>]*-->|<[^>]+>|\s)*([A-Z][a-z]{2} \d{1,2}, \d{4})/)?.[1];
    const updated = targetsUpdated ?? pageUpdated;

    // Latest Forecasts table: one row per individual dated rating action.
    const actions: AnalystAction[] = [];
    const tableStart = html.indexOf("Latest Forecasts");
    const tableEnd = html.indexOf("More Analyst Ratings", tableStart);
    const table = tableStart >= 0 ? html.slice(tableStart, tableEnd > tableStart ? tableEnd : undefined) : "";
    for (const rowMatch of table.matchAll(/<tr class="svelte-[^"]*"[^>]*>([\s\S]*?)<\/tr>/g)) {
      const row = rowMatch[1];
      const analyst = row.match(/analyst-name[^>]*title="([^"]+)"/)?.[1];
      const firm = row.match(/desktop-only max-w-\[120px\][^>]*>([^<]+)</)?.[1];
      const rating = row.match(/rounded-full[^>]*>([^<]+)<\/span>/)?.[1];
      const dateText = row.match(/whitespace-nowrap align-middle[^>]*>([A-Z][a-z]{2} \d{1,2}, \d{4})</)?.[1];
      if (!analyst || !rating || !dateText) continue;
      const date = parseDateLabel(dateText);
      if (date == null) continue;
      const action = row.match(/desktop-only text-smaller[^>]*>(?:<!--[^>]*-->)*(?:<span[^>]*>)?([^<]+)/)?.[1]?.trim() || null;
      const targetCell = row.match(/desktop-only min-w-\[80px\][^>]*>([\s\S]*?)<\/td>/)?.[1] ?? "";
      const amounts = [...targetCell.matchAll(/\$([\d,]+(?:\.\d+)?)/g)].map((m) => Number(m[1].replace(/,/g, "")));
      actions.push({
        analyst: unescapeHtml(analyst),
        firm: firm ? unescapeHtml(firm) : "",
        rating: unescapeHtml(rating),
        score: scoreForLabel(rating),
        action: action ? unescapeHtml(action) : null,
        target: amounts.length ? amounts[amounts.length - 1] : null,
        prevTarget: amounts.length > 1 ? amounts[0] : null,
        date,
        source: "StockAnalysis",
        url,
      });
    }
    actions.sort((a, b) => b.date - a.date);

    if (!consensus && !avg && !actions.length) {
      return { src: { ...base, note: "Fetched, but no consensus could be parsed — open the source link" }, actions };
    }
    return {
      src: {
        ...base, available: true, consensus,
        score: scoreForLabel(consensus),
        avgTarget: avg ? Number(avg.replace(/,/g, "")) : null,
        lowTarget: low ? Number(low.replace(/,/g, "")) : null,
        highTarget: high ? Number(high.replace(/,/g, "")) : null,
        note: analysts ? `${analysts} analysts polled by S&P Global` : null,
        postedAt: updated ? parseDateLabel(updated) : null,
        dateLabel: targetsUpdated ? "Price targets last updated" : pageUpdated ? "Last updated" : null,
      },
      actions,
    };
  } catch {
    return { src: base, actions: [] };
  }
}

/** Attempt a bot-protected source; parse a consensus/target if the page is served. */
async function attemptedSource(source: string, url: string): Promise<AnalystSource> {
  const base: AnalystSource = { source, url, available: false, consensus: null, score: null, avgTarget: null, highTarget: null, lowTarget: null, note: "Blocked for automated fetch — open the source link", postedAt: null, dateLabel: null };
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

/**
 * Lean per-ticker summary for the Portfolio "Analyst coverage" grids.
 * Only what those grids render: overall direction, targets, latest rating
 * date, the most recent dated actions (capped), and next earnings.
 * Omits news, per-source cards and other heavy fields from Insights, so a
 * batch of these is a fraction of the size of N full insights payloads.
 */
export interface CoverageAction {
  analyst: string;
  firm: string;
  rating: string;
  score: number | null;
  action: string | null;
  target: number | null;
  prevTarget: number | null;
  date: number;
}
export interface CoverageItem {
  ticker: string;
  overall: OverallDirection | null;
  avgTarget: number | null;
  highTarget: number | null;
  lowTarget: number | null;
  latestRatingAt: number | null;
  actions: CoverageAction[];
  /** Source page for the individual actions (same for all of them). */
  actionsUrl: string | null;
  earnings: { date: number; sources: number; url: string } | null;
  fetchedAt: number;
}

const round3 = (n: number | null) => (n == null ? null : Math.round(n * 1000) / 1000);

export function summarizeCoverage(ins: Insights, maxActions = 10): CoverageItem {
  const targetSrc = ins.sources.find((s) => s.available && s.avgTarget != null);
  const upcoming = ins.earnings
    .filter((e) => e.date >= Date.now() - 86_400_000)
    .sort((a, b) => a.date - b.date);
  return {
    ticker: ins.ticker,
    overall: ins.overall ? { ...ins.overall, score: round3(ins.overall.score) as number } : null,
    avgTarget: targetSrc?.avgTarget ?? null,
    highTarget: targetSrc?.highTarget ?? null,
    lowTarget: targetSrc?.lowTarget ?? null,
    latestRatingAt: ins.actions.length ? Math.max(...ins.actions.map((a) => a.date)) : null,
    actions: ins.actions.slice(0, maxActions).map((a) => ({
      analyst: a.analyst, firm: a.firm, rating: a.rating, score: round3(a.score),
      action: a.action, target: a.target, prevTarget: a.prevTarget, date: a.date,
    })),
    actionsUrl: ins.actions[0]?.url ?? null,
    earnings: upcoming.length
      ? { date: upcoming[0].date, sources: upcoming.length, url: upcoming[0].url }
      : null,
    fetchedAt: ins.fetchedAt,
  };
}

/** Coverage summaries for many tickers in parallel, reusing the per-ticker cache. */
export async function getCoverage(tickers: string[]): Promise<CoverageItem[]> {
  return Promise.all(tickers.map(async (t) => summarizeCoverage(await getInsights(t))));
}

export async function getInsights(ticker: string): Promise<Insights> {
  return cached(`insights:${ticker}`, 6 * 3600_000, async () => {
    const [tv, zk, sa, mb, tr, nw] = await Promise.all([
      tradingView(ticker),
      zacks(ticker),
      stockAnalysis(ticker),
      attemptedSource("MarketBeat", `https://www.marketbeat.com/stocks/NASDAQ/${ticker}/price-target/`),
      attemptedSource("TipRanks", `https://www.tipranks.com/stocks/${ticker.toLowerCase()}/forecast`),
      news(ticker),
    ]);
    // Newest posted first; sources that publish no date (or are unavailable) go last.
      const sources = [tv.src, zk.src, sa.src, mb, tr].sort(
      (a, b) => (b.postedAt ?? -Infinity) - (a.postedAt ?? -Infinity)
    );
    return {
      ticker,
      sources,
      actions: sa.actions,
      overall: overallDirection(sources),
      earnings: [...tv.earnings, ...zk.earnings],
      news: nw,
      fetchedAt: Date.now(),
    };
  });
}
