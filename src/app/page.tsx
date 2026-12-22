import { auth, devBypassEnabled, signIn } from "@/auth";
import Dashboard from "@/components/Dashboard";

export const dynamic = "force-dynamic";

export default async function Page() {
  if (devBypassEnabled()) {
    return <Dashboard userName="dev-user-1" devMode />;
  }
  const session = await auth();
  if (!session?.user?.id) {
    // Logged-out visitors see only the login screen.
    return (
      <main className="login">
        <h1>Watchlist Dashboard</h1>
        <p className="muted">
          Live charts, watchlist, analyst ratings and price alerts — with a
          portfolio that only you can see. Sign in with Google to get your own
          empty portfolio; nobody else can see your holdings.
        </p>
        <form
          action={async () => {
            "use server";
            await signIn("google");
          }}
        >
          <button type="submit" className="google">Sign in with Google</button>
        </form>
      </main>
    );
  }
  return <Dashboard userName={session.user.name ?? session.user.email ?? "Signed in"} devMode={false} />;
}
