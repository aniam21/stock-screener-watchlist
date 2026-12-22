import { fail, json, marketRateLimit, requireUser } from "@/lib/api";
import { validTicker } from "@/lib/types";
import { getInsights } from "@/lib/analysts";

export async function GET(req: Request) {
  const { user, response } = await requireUser(req);
  if (!user) return response;
  if (!marketRateLimit(req, user.id)) return fail("Rate limited", 429);
  const ticker = validTicker(new URL(req.url).searchParams.get("ticker"));
  if (!ticker) return fail("Invalid ticker");
  return json(await getInsights(ticker));
}
