# Watchlist Dashboard (multi-user)

Standalone version of the Watchlist Dashboard, ready to deploy to **Vercel**
from a **private GitHub repo**. Anyone with a Google account can sign in and
gets their **own** empty portfolio/watchlist/alerts — every query is scoped by
the Google user id (`sub`), so users can never see each other's data.
Logged-out visitors see only a login screen; all data API routes return 401
when unauthenticated.

Features: watchlist with live regular-session prices (may be delayed),
sparklines, labeled premarket/after-hours/overnight prices (display-only —
portfolio totals, earnings and alerts use regular-session prices), interactive
candlestick chart (pan, axis stretch, pinch/Ctrl+scroll zoom, candle
timeframes 15m–1M with 1D default, separate "Zoom to" row, volume, MA20/50,
shaded extended hours, average-cost line), portfolio tab with holdings CRUD,
earned/lost, allocation, value-history (today's share counts at past closes),
in-app price alerts with ±5%/±10% presets (banner only — no chat/push
notification; checked every minute while the site is open), analyst ratings
per stock with per-source snapshots and links, news and next-earnings
estimates.

Analyst sources: TradingView and Zacks are fetched server-side and work from
datacenter IPs; StockAnalysis parsed successfully in verification
(Strong Buy, $11.17 avg target for SOUN on 2026-12-22) but is
Cloudflare-fronted and may intermittently block. MarketBeat and TipRanks
bot-block automated fetches (403) from most server IPs; the app still attempts them and
degrades gracefully to "unavailable" + source link, and they light up
automatically if the deployment IP is allowed. Disagreements between sources
are shown side by side. Individual analyst rating actions were not reliably
fetchable from a free source, so they are not shown rather than fabricated.

## Stack

- Next.js (App Router, TypeScript) — deploys to Vercel as-is.
- Auth.js (next-auth v5), Google provider only, JWT sessions.
- Postgres via `pg` using `DATABASE_URL` (Neon on Vercel). Tables
  (`users`, `watchlist`, `holdings`, `alerts`) are created if not exists on
  first use — no migration step. If `DATABASE_URL` is missing in production
  the app fails with a clear error instead of silently losing data.
- Market data server-side from Yahoo Finance's chart API
  (`includePrePost=true` for extended hours), cached in memory. Basic
  per-user/IP rate limiting and strict ticker validation on market-data routes.

## Setup

### 1. Google OAuth client

1. Go to [Google Cloud Console](https://console.cloud.google.com/) →
   **APIs & Services → OAuth consent screen**: choose **External**, fill in
   the app name and your email, and publish (or add test users while testing).
2. **APIs & Services → Credentials → Create credentials → OAuth client ID**,
   type **Web application**.
3. Add authorized redirect URIs (one per domain you use):
   - Production: `https://<your-domain>/api/auth/callback/google`
     (e.g. `https://stock-screener.vercel.app/api/auth/callback/google`)
   - Local dev: `http://localhost:3000/api/auth/callback/google`
4. Copy the **Client ID** and **Client secret**.

### 2. Database (Neon via Vercel)

In your Vercel project: **Storage → Create Database → Neon (Postgres)** and
connect it to the project. Vercel injects `DATABASE_URL` automatically.
(Any Postgres works — just set `DATABASE_URL` yourself.)

### 3. Environment variables (Vercel → Project → Settings → Environment Variables)

| Variable | Value |
| --- | --- |
| `AUTH_SECRET` | Random secret: `openssl rand -base64 32` |
| `AUTH_GOOGLE_ID` | Google OAuth Client ID |
| `AUTH_GOOGLE_SECRET` | Google OAuth Client secret |
| `DATABASE_URL` | Postgres connection string (auto-set by the Neon integration) |

See `.env.example`. **Never commit real values** — `.env*` is gitignored
except `.env.example`.

### 4. Deploy

1. Push this folder to a **private** GitHub repo.
2. In Vercel: **Add New → Project**, import the repo (framework preset:
   Next.js, defaults are fine), add the env vars above, deploy.
3. Add the resulting domain's redirect URI to the Google OAuth client
   (step 1.3) if you haven't yet, then sign in.

## Local development

```bash
npm install
cp .env.example .env.local   # fill in AUTH_SECRET, AUTH_GOOGLE_ID/SECRET, DATABASE_URL
npm run dev                  # http://localhost:3000
```

### Local-only dev bypass (no Google / no database)

For local verification only:

```bash
DEV_AUTH_BYPASS=1 npm run dev
```

This skips Google login and uses an in-memory store. Send header
`x-dev-user: alice` / `x-dev-user: bob` to act as different users and verify
per-user isolation. The bypass requires `NODE_ENV=development` **and**
`DEV_AUTH_BYPASS=1`, so it is impossible to enable in production
(`next start` / Vercel always run with `NODE_ENV=production`).

## Notes

- New users start with SOUN on the watchlist and an empty portfolio.
- Holdings without an average cost count toward value and today's move, but
  not toward earned/lost (labeled in the UI).
- Alerts are in-app banners only, evaluated on the 60-second poll while the
  site is open. There is no background/push notification.
- Quotes may be delayed depending on exchange/feed. Not investment advice.
