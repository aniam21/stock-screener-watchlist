import { fail, json, marketRateLimit, requireUser } from "@/lib/api";
import { validTicker } from "@/lib/types";
import { getCandles, getQuote, TIMEFRAMES, type Timeframe } from "@/lib/market";

export async function GET(req: Request) {
  const { user, response } = await requireUser(req);
  if (!user) return response;
  if (!marketRateLimit(req, user.id)) return fail("Rate limited", 429);
  const params = new URL(req.url).searchParams;
  const ticker = validTicker(params.get("ticker"));
  const tf = params.get("tf") as Timeframe;
  if (!ticker) return fail("Invalid ticker");
  if (!TIMEFRAMES.includes(tf)) return fail("Invalid timeframe (15m, 30m, 1h, 4h, 1D, 1W, 1M)");
  try {
    const [quote, candles] = await Promise.all([getQuote(ticker), getCandles(ticker, tf)]);
    return json({ quote, timeframe: tf, candles });
  } catch (e) {
    return fail(e instanceof Error ? e.message : "Chart unavailable", 502);
  }
}
