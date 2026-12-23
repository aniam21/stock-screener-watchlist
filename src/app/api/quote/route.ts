import { fail, json, marketRateLimit, requireUser } from "@/lib/api";
import { validTicker } from "@/lib/types";
import { getQuote } from "@/lib/market";
import { getInsights } from "@/lib/analysts";

export async function GET(req: Request) {
  const { user, response } = await requireUser(req);
  if (!user) return response;
  if (!marketRateLimit(req, user.id)) return fail("Rate limited", 429);
  const raw = new URL(req.url).searchParams.get("tickers") ?? "";
  const tickers = [...new Set(raw.split(",").map((t) => validTicker(t)).filter(Boolean) as string[])].slice(0, 50);
  if (!tickers.length) return fail("No valid tickers");
  const quotes = await Promise.all(
    tickers.map(async (t) => {
      try {
        const [quote, insights] = await Promise.all([getQuote(t), getInsights(t).catch(() => null)]);
        const tv = insights?.sources.find((s) => s.source === "TradingView");
        const zk = insights?.sources.find((s) => s.source === "Zacks");
        return {
          ...quote,
          analyst: insights?.overall || tv?.available || zk?.available
            ? {
                consensus: insights?.overall?.label ?? tv?.consensus ?? zk?.consensus ?? null,
                score: insights?.overall?.score ?? tv?.score ?? zk?.score ?? null,
                sourceCount: insights?.overall?.sourceCount ?? 0,
                avgTarget: tv?.avgTarget ?? null,
                highTarget: tv?.highTarget ?? null,
                lowTarget: tv?.lowTarget ?? null,
                upsidePct: tv?.avgTarget && quote.price ? ((tv.avgTarget - quote.price) / quote.price) * 100 : null,
              }
            : null,
        };
      } catch {
        return null;
      }
    })
  );
  return json({ quotes: quotes.filter(Boolean), fetchedAt: Date.now() });
}
