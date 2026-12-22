import { store } from "@/lib/db";
import { fail, json, requireUser } from "@/lib/api";
import { validTicker } from "@/lib/types";
import { getQuote } from "@/lib/market";

export async function POST(req: Request) {
  const { user, response } = await requireUser(req);
  if (!user) return response;
  const body = await req.json().catch(() => ({}));
  const ticker = validTicker(body.ticker);
  const shares = Number(body.shares);
  const avgCost = body.avgCost == null || body.avgCost === "" ? null : Number(body.avgCost);
  if (!ticker) return fail("Invalid ticker");
  if (!Number.isFinite(shares) || shares <= 0 || shares > 1e9) return fail("Shares must be a positive number");
  if (avgCost != null && (!Number.isFinite(avgCost) || avgCost <= 0)) return fail("Average cost must be positive");
  try {
    await getQuote(ticker);
  } catch {
    return fail(`Unknown ticker ${ticker}`, 404);
  }
  await store().upsertHolding(user.id, { ticker, shares, avgCost });
  return json({ ok: true });
}

export async function DELETE(req: Request) {
  const { user, response } = await requireUser(req);
  if (!user) return response;
  const ticker = validTicker(new URL(req.url).searchParams.get("ticker"));
  if (!ticker) return fail("Invalid ticker");
  await store().deleteHolding(user.id, ticker);
  return json({ ok: true });
}
