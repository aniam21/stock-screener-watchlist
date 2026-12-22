import { NextResponse } from "next/server";
import { currentUser } from "@/auth";
import { store } from "./db";
import { clientIp, rateLimit } from "./ratelimit";

export function json(data: unknown, status = 200) {
  return NextResponse.json(data, { status });
}
export function fail(message: string, status = 400) {
  return NextResponse.json({ error: message }, { status });
}

/** Auth guard for every data route: 401 unauthenticated. Ensures the user row exists. */
export async function requireUser(req: Request) {
  const user = await currentUser(req);
  if (!user) return { user: null, response: fail("Unauthorized", 401) };
  await store().ensureUser(user.id, user.email, user.name);
  return { user, response: null };
}

export function marketRateLimit(req: Request, userId: string): boolean {
  return rateLimit(`market:${userId}:${clientIp(req)}`, 180, 60_000);
}
