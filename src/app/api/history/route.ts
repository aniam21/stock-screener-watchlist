import { fail, json, marketRateLimit, requireUser } from "@/lib/api";
import { validTicker } from "@/lib/types";
import { getDailyCloses } from "@/lib/market";

/** Daily closes per ticker for the portfolio value-history chart. */
export async function GET(req: Request) {
  const { user, response } = await requireUser(req);
  if (!user) return response;
  if (!marketRateLimit(req, user.id)) return fail("Rate limited", 429);
  const raw = new URL(req.url).searchParams.get("tickers") ?? "";
  const tickers = [...new Set(raw.split(",").map((t) => validTicker(t)).filter(Boolean) as string[])].slice(0, 50);
  if (!tickers.length) return json({ closes: {} });
  const entries = await Promise.all(
    tickers.map(async (t) => [t, await getDailyCloses(t).catch(() => [])] as const)
  );
  return json({ closes: Object.fromEntries(entries) });
}
