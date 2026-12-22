import { store } from "@/lib/db";
import { fail, json, requireUser } from "@/lib/api";
import { validTicker } from "@/lib/types";

export async function POST(req: Request) {
  const { user, response } = await requireUser(req);
  if (!user) return response;
  const body = await req.json().catch(() => ({}));
  const ticker = validTicker(body.ticker);
  const direction = body.direction === "above" || body.direction === "below" ? body.direction : null;
  const price = Number(body.price);
  if (!ticker || !direction) return fail("Invalid alert");
  if (!Number.isFinite(price) || price <= 0) return fail("Alert price must be positive");
  const alert = await store().createAlert(user.id, ticker, direction, price);
  return json({ ok: true, alert });
}

/** PATCH {id, action:"trigger"|"rearm"} — alerts are evaluated client-side on
 *  poll against regular-session prices; trigger state persists per user. */
export async function PATCH(req: Request) {
  const { user, response } = await requireUser(req);
  if (!user) return response;
  const body = await req.json().catch(() => ({}));
  const id = Number(body.id);
  if (!Number.isInteger(id)) return fail("Invalid alert id");
  if (body.action === "trigger") await store().markAlertTriggered(user.id, id, Date.now());
  else if (body.action === "rearm") await store().rearmAlert(user.id, id);
  else return fail("Unknown action");
  return json({ ok: true });
}

export async function DELETE(req: Request) {
  const { user, response } = await requireUser(req);
  if (!user) return response;
  const id = Number(new URL(req.url).searchParams.get("id"));
  if (!Number.isInteger(id)) return fail("Invalid alert id");
  await store().deleteAlert(user.id, id);
  return json({ ok: true });
}
