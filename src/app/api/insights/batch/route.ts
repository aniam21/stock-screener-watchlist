import { fail, json, marketRateLimit, requireUser } from "@/lib/api";
import { validTicker } from "@/lib/types";
import { getCoverage } from "@/lib/analysts";

/**
 * GET /api/insights/batch?tickers=SOUN,AAPL,MSFT
 * Lean analyst-coverage summaries for many tickers in one request
 * (overall direction, targets, capped recent actions, next earnings).
 * The full per-ticker payload stays at /api/insights for the chart panel.
 */
const MAX_TICKERS = 30;

export async function GET(req: Request) {
  const { user, response } = await requireUser(req);
  if (!user) return response;
  if (!marketRateLimit(req, user.id)) return fail("Rate limited", 429);
  const raw = new URL(req.url).searchParams.get("tickers") ?? "";
  const parts = raw.split(",").map((s) => s.trim()).filter(Boolean);
  if (!parts.length) return fail("No tickers given");
  if (parts.length > MAX_TICKERS) return fail(`Too many tickers (max ${MAX_TICKERS})`);
  const tickers: string[] = [];
  for (const p of parts) {
    const t = validTicker(p);
    if (!t) return fail(`Invalid ticker: ${p.slice(0, 20)}`);
    if (!tickers.includes(t)) tickers.push(t);
  }
  const items = await getCoverage(tickers);
  return json({ items, fetchedAt: Date.now() });
}
