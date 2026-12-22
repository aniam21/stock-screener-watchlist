import { store } from "@/lib/db";
import { fail, json, requireUser } from "@/lib/api";
import { validTicker } from "@/lib/types";
import { getQuote } from "@/lib/market";

export async function POST(req: Request) {
  const { user, response } = await requireUser(req);
  if (!user) return response;
  const body = await req.json().catch(() => ({}));
  const ticker = validTicker(body.ticker);
  if (!ticker) return fail("Invalid ticker");
  try {
    await getQuote(ticker); // validate it exists before pinning
  } catch {
    return fail(`Unknown ticker ${ticker}`, 404);
  }
  await store().addWatch(user.id, ticker);
  return json({ ok: true, ticker });
}

export async function DELETE(req: Request) {
  const { user, response } = await requireUser(req);
  if (!user) return response;
  const ticker = validTicker(new URL(req.url).searchParams.get("ticker"));
  if (!ticker) return fail("Invalid ticker");
  await store().removeWatch(user.id, ticker);
  return json({ ok: true });
}
