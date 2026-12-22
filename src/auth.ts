import NextAuth from "next-auth";
import Google from "next-auth/providers/google";

// Google-only login, JWT sessions. Env: AUTH_SECRET, AUTH_GOOGLE_ID, AUTH_GOOGLE_SECRET.
// The Google `sub` claim becomes session.user.id and scopes every database query.
export const { handlers, auth, signIn, signOut } = NextAuth({
  providers: [Google],
  session: { strategy: "jwt" },
  trustHost: true,
  callbacks: {
    jwt({ token, profile }) {
      if (profile?.sub) token.sub = profile.sub;
      return token;
    },
    session({ session, token }) {
      if (session.user && token.sub) session.user.id = token.sub;
      return session;
    },
  },
});

/**
 * Local-verification bypass. Impossible to enable in production: it requires
 * NODE_ENV=development (only `next dev`) AND an explicit DEV_AUTH_BYPASS=1.
 * `next start` / Vercel always run with NODE_ENV=production.
 */
export function devBypassEnabled(): boolean {
  return process.env.NODE_ENV === "development" && process.env.DEV_AUTH_BYPASS === "1";
}

/** Resolve the signed-in user id, or null. Dev bypass: `x-dev-user` header picks the fake user. */
export async function currentUserId(req?: Request): Promise<string | null> {
  if (devBypassEnabled()) {
    return req?.headers.get("x-dev-user")?.trim() || "dev-user-1";
  }
  const session = await auth();
  return session?.user?.id ?? null;
}

export async function currentUser(req?: Request) {
  if (devBypassEnabled()) {
    const id = (await currentUserId(req))!;
    return { id, name: id, email: `${id}@localhost`, image: null as string | null };
  }
  const session = await auth();
  if (!session?.user?.id) return null;
  return {
    id: session.user.id,
    name: session.user.name ?? null,
    email: session.user.email ?? null,
    image: session.user.image ?? null,
  };
}
