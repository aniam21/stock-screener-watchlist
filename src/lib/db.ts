import { Pool } from "pg";
import { devBypassEnabled } from "@/auth";
import type { Alert, Holding, UserData } from "./types";

/**
 * Per-user store. Production: Postgres via DATABASE_URL (Neon on Vercel),
 * tables created if not exists on first use — no migration step.
 * Local dev only (dev bypass, no DATABASE_URL): in-memory store.
 * Every query is scoped by user_id; there is no cross-user read path.
 */

interface Store {
  ensureUser(id: string, email: string | null, name: string | null): Promise<void>;
  getUserData(id: string): Promise<UserData>;
  addWatch(id: string, ticker: string): Promise<void>;
  removeWatch(id: string, ticker: string): Promise<void>;
  upsertHolding(id: string, h: Holding): Promise<void>;
  deleteHolding(id: string, ticker: string): Promise<void>;
  createAlert(id: string, ticker: string, direction: "above" | "below", price: number): Promise<Alert>;
  deleteAlert(id: string, alertId: number): Promise<void>;
  markAlertTriggered(id: string, alertId: number, at: number): Promise<void>;
  rearmAlert(id: string, alertId: number): Promise<void>;
  /** Move an alert to a new price/direction and re-arm it (clears triggered_at). */
  moveAlert(id: string, alertId: number, direction: "above" | "below", price: number): Promise<void>;
}

// ---------- Postgres ----------
let pool: Pool | null = null;
let schemaReady: Promise<void> | null = null;

function getPool(): Pool {
  if (!pool) {
    const url = process.env.DATABASE_URL;
    if (!url) {
      throw new Error(
        "DATABASE_URL is not set. In production this app requires Postgres (e.g. Neon via the Vercel Marketplace) so user data is never silently lost."
      );
    }
    pool = new Pool({
      connectionString: url,
      ssl: /localhost|127\.0\.0\.1/.test(url) ? undefined : { rejectUnauthorized: false },
      max: 5,
    });
  }
  return pool;
}

function ensureSchema(): Promise<void> {
  if (!schemaReady) {
    schemaReady = (async () => {
      const db = getPool();
      await db.query(`
        CREATE TABLE IF NOT EXISTS users (
          id TEXT PRIMARY KEY, email TEXT, name TEXT,
          created_at TIMESTAMPTZ NOT NULL DEFAULT now()
        );
        CREATE TABLE IF NOT EXISTS watchlist (
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          ticker TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
          PRIMARY KEY (user_id, ticker)
        );
        CREATE TABLE IF NOT EXISTS holdings (
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          ticker TEXT NOT NULL, shares DOUBLE PRECISION NOT NULL,
          avg_cost DOUBLE PRECISION, updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
          PRIMARY KEY (user_id, ticker)
        );
        CREATE TABLE IF NOT EXISTS alerts (
          id BIGSERIAL PRIMARY KEY,
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          ticker TEXT NOT NULL, direction TEXT NOT NULL CHECK (direction IN ('above','below')),
          price DOUBLE PRECISION NOT NULL,
          triggered_at TIMESTAMPTZ, created_at TIMESTAMPTZ NOT NULL DEFAULT now()
        );
        CREATE INDEX IF NOT EXISTS alerts_user_idx ON alerts(user_id);
      `);
    })();
  }
  return schemaReady;
}

const pgStore: Store = {
  async ensureUser(id, email, name) {
    await ensureSchema();
    const db = getPool();
    const r = await db.query(
      `INSERT INTO users(id,email,name) VALUES($1,$2,$3)
       ON CONFLICT(id) DO UPDATE SET email=EXCLUDED.email, name=EXCLUDED.name
       RETURNING (xmax = 0) AS inserted`,
      [id, email, name]
    );
    if (r.rows[0]?.inserted) {
      // New users start with SOUN on the watchlist and an empty portfolio.
      await db.query(`INSERT INTO watchlist(user_id,ticker) VALUES($1,'SOUN') ON CONFLICT DO NOTHING`, [id]);
    }
  },
  async getUserData(id) {
    await ensureSchema();
    const db = getPool();
    const [w, h, a] = await Promise.all([
      db.query(`SELECT ticker FROM watchlist WHERE user_id=$1 ORDER BY created_at`, [id]),
      db.query(`SELECT ticker,shares,avg_cost FROM holdings WHERE user_id=$1 ORDER BY ticker`, [id]),
      db.query(
        `SELECT id,ticker,direction,price,triggered_at,created_at FROM alerts WHERE user_id=$1 ORDER BY created_at DESC`,
        [id]
      ),
    ]);
    return {
      watchlist: w.rows.map((r) => r.ticker),
      holdings: h.rows.map((r) => ({ ticker: r.ticker, shares: Number(r.shares), avgCost: r.avg_cost == null ? null : Number(r.avg_cost) })),
      alerts: a.rows.map(rowToAlert),
    };
  },
  async addWatch(id, ticker) {
    await ensureSchema();
    await getPool().query(`INSERT INTO watchlist(user_id,ticker) VALUES($1,$2) ON CONFLICT DO NOTHING`, [id, ticker]);
  },
  async removeWatch(id, ticker) {
    await ensureSchema();
    await getPool().query(`DELETE FROM watchlist WHERE user_id=$1 AND ticker=$2`, [id, ticker]);
  },
  async upsertHolding(id, h) {
    await ensureSchema();
    await getPool().query(
      `INSERT INTO holdings(user_id,ticker,shares,avg_cost) VALUES($1,$2,$3,$4)
       ON CONFLICT(user_id,ticker) DO UPDATE SET shares=EXCLUDED.shares, avg_cost=EXCLUDED.avg_cost, updated_at=now()`,
      [id, h.ticker, h.shares, h.avgCost]
    );
  },
  async deleteHolding(id, ticker) {
    await ensureSchema();
    await getPool().query(`DELETE FROM holdings WHERE user_id=$1 AND ticker=$2`, [id, ticker]);
  },
  async createAlert(id, ticker, direction, price) {
    await ensureSchema();
    const r = await getPool().query(
      `INSERT INTO alerts(user_id,ticker,direction,price) VALUES($1,$2,$3,$4)
       RETURNING id,ticker,direction,price,triggered_at,created_at`,
      [id, ticker, direction, price]
    );
    return rowToAlert(r.rows[0]);
  },
  async deleteAlert(id, alertId) {
    await ensureSchema();
    await getPool().query(`DELETE FROM alerts WHERE user_id=$1 AND id=$2`, [id, alertId]);
  },
  async markAlertTriggered(id, alertId, at) {
    await ensureSchema();
    await getPool().query(
      `UPDATE alerts SET triggered_at=to_timestamp($3) WHERE user_id=$1 AND id=$2 AND triggered_at IS NULL`,
      [id, alertId, at / 1000]
    );
  },
  async rearmAlert(id, alertId) {
    await ensureSchema();
    await getPool().query(`UPDATE alerts SET triggered_at=NULL WHERE user_id=$1 AND id=$2`, [id, alertId]);
  },
  async moveAlert(id, alertId, direction, price) {
    await ensureSchema();
    await getPool().query(
      `UPDATE alerts SET price=$3, direction=$4, triggered_at=NULL WHERE user_id=$1 AND id=$2`,
      [id, alertId, price, direction]
    );
  },
};

function rowToAlert(r: Record<string, unknown>): Alert {
  return {
    id: Number(r.id),
    ticker: String(r.ticker),
    direction: r.direction as "above" | "below",
    price: Number(r.price),
    triggeredAt: r.triggered_at ? new Date(r.triggered_at as string).getTime() : null,
    createdAt: new Date(r.created_at as string).getTime(),
  };
}

// ---------- In-memory (local dev bypass only) ----------
const mem = new Map<string, UserData>();
let memAlertSeq = 1;
function memData(id: string): UserData {
  let d = mem.get(id);
  if (!d) { d = { watchlist: ["SOUN"], holdings: [], alerts: [] }; mem.set(id, d); }
  return d;
}
const memStore: Store = {
  async ensureUser(id) { memData(id); },
  async getUserData(id) { return structuredClone(memData(id)); },
  async addWatch(id, t) { const d = memData(id); if (!d.watchlist.includes(t)) d.watchlist.push(t); },
  async removeWatch(id, t) { const d = memData(id); d.watchlist = d.watchlist.filter((x) => x !== t); },
  async upsertHolding(id, h) {
    const d = memData(id);
    const i = d.holdings.findIndex((x) => x.ticker === h.ticker);
    if (i >= 0) d.holdings[i] = h; else d.holdings.push(h);
  },
  async deleteHolding(id, t) { const d = memData(id); d.holdings = d.holdings.filter((x) => x.ticker !== t); },
  async createAlert(id, ticker, direction, price) {
    const a: Alert = { id: memAlertSeq++, ticker, direction, price, triggeredAt: null, createdAt: Date.now() };
    memData(id).alerts.unshift(a);
    return a;
  },
  async deleteAlert(id, alertId) { const d = memData(id); d.alerts = d.alerts.filter((a) => a.id !== alertId); },
  async markAlertTriggered(id, alertId, at) {
    const a = memData(id).alerts.find((x) => x.id === alertId);
    if (a && !a.triggeredAt) a.triggeredAt = at;
  },
  async rearmAlert(id, alertId) {
    const a = memData(id).alerts.find((x) => x.id === alertId);
    if (a) a.triggeredAt = null;
  },
  async moveAlert(id, alertId, direction, price) {
    const a = memData(id).alerts.find((x) => x.id === alertId);
    if (a) { a.price = price; a.direction = direction; a.triggeredAt = null; }
  },
};

export function store(): Store {
  if (process.env.DATABASE_URL) return pgStore;
  if (devBypassEnabled()) return memStore;
  // Production without DATABASE_URL: pgStore.getPool() throws a clear error.
  return pgStore;
}
