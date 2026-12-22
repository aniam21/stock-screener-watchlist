import { store } from "@/lib/db";
import { json, requireUser } from "@/lib/api";

export async function GET(req: Request) {
  const { user, response } = await requireUser(req);
  if (!user) return response;
  const data = await store().getUserData(user.id);
  return json({ user: { name: user.name, email: user.email, image: user.image }, ...data });
}
