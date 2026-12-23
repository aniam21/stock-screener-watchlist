"use client";
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { signOut } from "next-auth/react";
import Chart from "./Chart";
import type { Alert, Candle, Holding, Quote } from "@/lib/types";
import type { AnalystSource, CoverageItem, Insights } from "@/lib/analysts";
import { arrowForScore, colorForScore, spectrumPct } from "@/lib/analystScore";

type QuoteX = Quote & {
  analyst: { consensus: string | null; score: number | null; sourceCount: number; avgTarget: number | null; highTarget: number | null; lowTarget: number | null; upsidePct: number | null } | null;
};
const TFS = ["15m", "30m", "1h", "4h", "1D", "1W", "1M"] as const;
const ZOOMS: [string, number][] = [["1D", 1], ["1W", 7], ["1M", 30], ["3M", 91], ["6M", 182], ["1Y", 365], ["5Y", 1826], ["Max", 36500]];
const BARS_PER_DAY: Record<string, number> = { "15m": 64, "30m": 32, "1h": 16, "4h": 4, "1D": 0.69, "1W": 0.14, "1M": 0.033 };

const fmt$ = (n: number | null | undefined, d = 2) =>
  n == null || !Number.isFinite(n) ? "—" : `$${n.toLocaleString(undefined, { minimumFractionDigits: d, maximumFractionDigits: d })}`;
const fmtPct = (n: number | null | undefined) =>
  n == null || !Number.isFinite(n) ? "—" : `${n >= 0 ? "+" : ""}${n.toFixed(2)}%`;
const cls = (n: number) => (n >= 0 ? "up" : "down");
const sessionLabel = (s: string) =>
  ({ premarket: "Premarket", regular: "Market open", "after-hours": "After hours", overnight: "Overnight", closed: "Market closed" } as Record<string, string>)[s] ?? s;

function Sparkline({ q, avgCost, showCost }: { q: QuoteX; avgCost: number | null; showCost: boolean }) {
  const pts = q.sparkline;
  if (pts.length < 2) return <span className="muted">—</span>;
  const W = 110, H = 34;
  let lo = Math.min(...pts.map((p) => p.c)), hi = Math.max(...pts.map((p) => p.c));
  if (showCost && avgCost) { lo = Math.min(lo, avgCost); hi = Math.max(hi, avgCost); }
  const pad = (hi - lo) * 0.1 || 0.01; lo -= pad; hi += pad;
  const X = (i: number) => (i / (pts.length - 1)) * W;
  const Y = (c: number) => H - ((c - lo) / (hi - lo)) * H;
  const line = (sel: (p: { ext: boolean }) => boolean) =>
    pts.map((p, i) => (sel(p) ? `${X(i)},${Y(p.c)}` : null)).filter(Boolean).join(" ");
  const up = pts[pts.length - 1].c >= pts[0].c;
  return (
    <svg width={W} height={H} className="spark">
      {showCost && avgCost != null && (
        <line x1={0} x2={W} y1={Y(avgCost)} y2={Y(avgCost)} stroke="#bc8cff" strokeDasharray="4 3" />
      )}
      <polyline points={line((p) => !p.ext)} fill="none" stroke={up ? "#2ea043" : "#f85149"} strokeWidth={1.6} />
      <polyline points={line((p) => p.ext)} fill="none" stroke="#8b949e" strokeWidth={1.6} strokeDasharray="3 2" />
    </svg>
  );
}



/** "18 Dec 2026" */
const fmtDate = (ms: number) =>
  new Date(ms).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
/** "today" / "5d ago" / "3mo ago" */
function fmtAgo(ms: number): string {
  const days = Math.floor((Date.now() - ms) / 86_400_000);
  if (days <= 0) return "today";
  if (days === 1) return "1d ago";
  if (days < 60) return `${days}d ago`;
  const months = Math.round(days / 30.44);
  return months < 24 ? `${months}mo ago` : `${Math.round(days / 365.25)}y ago`;
}

/** Colour-coded direction pill, e.g. "▲ Buy". */
function AnalystPill({ label, score }: { label: string | null; score: number | null }) {
  if (!label) return null;
  const c = score != null ? colorForScore(score) : "#8b949e";
  return (
    <span className="analyst-pill" style={{ color: c, borderColor: c, background: `${c}22` }}>
      {score != null ? `${arrowForScore(score)} ` : ""}{label}
    </span>
  );
}

/** Mini Strong Sell → Strong Buy spectrum with a marker at the score. */
function MiniSpectrum({ score }: { score: number | null }) {
  if (score == null) return null;
  return (
    <div className="mini-spectrum" title={`Analyst direction ${score.toFixed(2)} (−1 Strong Sell … +1 Strong Buy)`}>
      <div className="spectrum-track" />
      <div className="spectrum-marker" style={{ left: `${spectrumPct(score)}%`, background: colorForScore(score) }} />
    </div>
  );
}

/**
 * Skeleton placeholder rows for a pf-grid: same grid class (so columns line
 * up with the real rows), one shimmer bar per cell. `cellClasses` carries the
 * per-column classes (alignment / responsive hiding) of the real grid.
 */
function GridSkeleton({ gridClass, rows, cellClasses }: { gridClass: string; rows: number; cellClasses: string[] }) {
  const widths = ["72%", "55%", "80%", "64%", "48%", "70%", "58%"];
  return (
    <div aria-hidden="true">
      {Array.from({ length: rows }, (_, r) => (
        <div key={r} className={`pf-grid-row ${gridClass} pf-skel-row`}>
          {cellClasses.map((c, i) => (
            <span key={i} className={c}>
              <span className="skel-bar" style={{ width: widths[(r + i) % widths.length] }} />
            </span>
          ))}
        </div>
      ))}
    </div>
  );
}

/** Big overall-direction visual: spectrum, overall marker, per-source markers. */
function AnalystDirection({ insights, price }: { insights: Insights; price: number | null }) {
  const overall = insights.overall;
  const scored = insights.sources.filter((s) => s.available && s.score != null);
  const targetSrc = insights.sources.find((s) => s.available && s.avgTarget != null);
  if (!overall && !targetSrc) return null;
  return (
    <div className="analyst-direction">
      {overall && (
        <>
          <div className="row wrapflex" style={{ margin: "2px 0 6px" }}>
            <span className="muted small">Overall analyst direction</span>
            <strong style={{ fontSize: 26, color: colorForScore(overall.score) }}>
              {arrowForScore(overall.score)} {overall.label}
            </strong>
            <span className="muted small">average of {overall.sourceCount} source{overall.sourceCount === 1 ? "" : "s"} · score {overall.score.toFixed(2)} (−1…+1)</span>
          </div>
          <div className="spectrum">
            <div className="spectrum-track big" />
            {scored.map((s) => (
              <div key={s.source} className="spectrum-src" style={{ left: `${spectrumPct(s.score as number)}%` }}
                title={`${s.source}: ${s.consensus ?? ""} (${(s.score as number).toFixed(2)})`}>
                <div className="spectrum-src-dot" style={{ background: colorForScore(s.score as number) }} />
                <div className="spectrum-src-label" style={{ color: colorForScore(s.score as number) }}>{s.source}</div>
              </div>
            ))}
            <div className="spectrum-overall" style={{ left: `${spectrumPct(overall.score)}%`, borderColor: colorForScore(overall.score) }} />
          </div>
          <div className="spectrum-scale">
            <span style={{ color: "#f85149" }}>Strong Sell</span><span style={{ color: "#f0883e" }}>Sell</span>
            <span style={{ color: "#d29922" }}>Neutral</span><span style={{ color: "#7ee787" }}>Buy</span>
            <span style={{ color: "#3fb950" }}>Strong Buy</span>
          </div>
          <p className="muted small" style={{ margin: "4px 0 10px" }}>
            Each dot is one source — sources count different analysts over different windows, so they can disagree; the ring is their average.
          </p>
        </>
      )}
      {targetSrc && price != null && <TargetScale src={targetSrc} price={price} />}
    </div>
  );
}

/** Current price vs low / average / high analyst target on one scale. */
function TargetScale({ src, price }: { src: AnalystSource; price: number }) {
  const avg = src.avgTarget as number;
  const lo = src.lowTarget ?? avg, hi = src.highTarget ?? avg;
  const min = Math.min(lo, price), max = Math.max(hi, price);
  const pad = (max - min) * 0.06 || 1;
  const X = (v: number) => ((v - (min - pad)) / (max - min + 2 * pad)) * 100;
  const upside = ((avg - price) / price) * 100;
  const mark = (v: number, label: string, color: string, top: boolean) => (
    <div className="target-mark" style={{ left: `${X(v)}%` }} title={`${label} ${fmt$(v)}`}>
      <div className="target-tick" style={{ background: color }} />
      <div className={top ? "target-label top" : "target-label"} style={{ color }}>{label}<br />{fmt$(v)}</div>
    </div>
  );
  return (
    <div style={{ margin: "6px 0 14px" }}>
      <div className="row wrapflex" style={{ margin: "0 0 2px" }}>
        <span className="muted small">Price vs {src.source} target</span>
        <strong className={cls(upside)}>{fmtPct(upside)} to avg target</strong>
      </div>
      <div className="target-scale">
        <div className="target-range" style={{ left: `${X(lo)}%`, width: `${Math.max(1, X(hi) - X(lo))}%` }} />
        {mark(lo, "Low", "#8b949e", false)}
        {mark(avg, "Avg target", upside >= 0 ? "#3fb950" : "#f85149", true)}
        {mark(hi, "High", "#8b949e", false)}
        {mark(price, "Now", "#e6edf3", true)}
      </div>
    </div>
  );
}

export default function Dashboard({ userName, devMode }: { userName: string; devMode: boolean }) {
  const [tab, setTab] = useState<"dashboard" | "portfolio">("dashboard");
  const [watchlist, setWatchlist] = useState<string[]>([]);
  const [holdings, setHoldings] = useState<Holding[]>([]);
  const [alerts, setAlerts] = useState<Alert[]>([]);
  const [quotes, setQuotes] = useState<Record<string, QuoteX>>({});
  const [selected, setSelected] = useState("SOUN");
  const [tf, setTf] = useState<string>("1D");
  const [zoom, setZoom] = useState("1Y");
  const [candles, setCandles] = useState<Candle[]>([]);
  const [insights, setInsights] = useState<Insights | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [showCost, setShowCost] = useState(true);
  const [sort, setSort] = useState<{ key: string; dir: 1 | -1 }>({ key: "ticker", dir: 1 });
  const [newTicker, setNewTicker] = useState("");
  const [msg, setMsg] = useState("");
  const [toast, setToast] = useState<string | null>(null);
  const [alertForm, setAlertForm] = useState<{ ticker: string; direction: "above" | "below"; price: string } | null>(null);
  const [holdingForm, setHoldingForm] = useState({ ticker: "", shares: "", avgCost: "" });
  const [openHolding, setOpenHolding] = useState<string | null>(null);
  const [history, setHistory] = useState<{ t: number; v: number }[]>([]);
  // Portfolio analyst coverage: null = all holdings (default).
  const [pfSelection, setPfSelection] = useState<string[] | null>(null);
  const [pfInsights, setPfInsights] = useState<Record<string, CoverageItem>>({});
  const [pfLoading, setPfLoading] = useState<Record<string, boolean>>({});
  const [pfErrors, setPfErrors] = useState<Record<string, string>>({});
  const [pfShow, setPfShow] = useState(20);
  const [pfSort, setPfSort] = useState<"upside" | "recent" | "ticker">("upside");
  const [pfNonce, setPfNonce] = useState(0);
  const pfCache = useRef(new Map<string, { at: number; data: CoverageItem }>());
  const pfInflight = useRef(new Set<string>());
  const alertsRef = useRef<Alert[]>([]);
  alertsRef.current = alerts;

  const api = useCallback(async (url: string, init?: RequestInit) => {
    const res = await fetch(url, { headers: { "Content-Type": "application/json" }, ...init });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
    return data;
  }, []);

  const loadMe = useCallback(async () => {
    const d = await api("/api/me");
    setWatchlist(d.watchlist); setHoldings(d.holdings); setAlerts(d.alerts);
    return d;
  }, [api]);

  const loadQuotes = useCallback(async (tickers: string[]) => {
    if (!tickers.length) return;
    const d = await api(`/api/quote?tickers=${tickers.join(",")}`);
    const map: Record<string, QuoteX> = {};
    for (const q of d.quotes as QuoteX[]) map[q.ticker] = q;
    setQuotes((prev) => ({ ...prev, ...map }));
    // Evaluate alerts against regular-session prices only.
    for (const a of alertsRef.current) {
      if (a.triggeredAt) continue;
      const q = map[a.ticker];
      if (!q) continue;
      const hit = a.direction === "above" ? q.price >= a.price : q.price <= a.price;
      if (hit) {
        await api("/api/alerts", { method: "PATCH", body: JSON.stringify({ id: a.id, action: "trigger" }) }).catch(() => {});
        setAlerts((prev) => prev.map((x) => (x.id === a.id ? { ...x, triggeredAt: Date.now() } : x)));
      }
    }
  }, [api]);

  useEffect(() => {
    (async () => {
      try {
        const d = await loadMe();
        const tickers = [...new Set([...d.watchlist, ...d.holdings.map((h: Holding) => h.ticker), ...d.alerts.map((a: Alert) => a.ticker)])];
        await loadQuotes(tickers);
        if (d.watchlist.length) setSelected(d.watchlist[0]);
      } catch (e) { setMsg(e instanceof Error ? e.message : "Failed to load"); }
    })();
  }, [loadMe, loadQuotes]);

  // Poll quotes every 60s while open (alerts evaluated on each poll).
  const allTickers = useMemo(
    () => [...new Set([...watchlist, ...holdings.map((h) => h.ticker), ...alerts.map((a) => a.ticker)])],
    [watchlist, holdings, alerts]
  );
  useEffect(() => {
    if (!allTickers.length) return;
    const id = setInterval(() => loadQuotes(allTickers).catch(() => {}), 60_000);
    return () => clearInterval(id);
  }, [allTickers, loadQuotes]);

  useEffect(() => {
    api(`/api/chart?ticker=${selected}&tf=${tf}`)
      .then((d) => { setCandles(d.candles); setQuotes((p) => ({ ...p, [selected]: { ...p[selected], ...d.quote, analyst: p[selected]?.analyst ?? null } })); })
      .catch((e) => setMsg(e.message));
    setInsights(null);
    api(`/api/insights?ticker=${selected}`).then(setInsights).catch(() => setInsights(null));
  }, [selected, tf, api]);

  // Portfolio history: today's share counts at past daily closes.
  useEffect(() => {
    if (!holdings.length) { setHistory([]); return; }
    api(`/api/history?tickers=${holdings.map((h) => h.ticker).join(",")}`)
      .then((d) => {
        const byDay = new Map<number, number>();
        for (const h of holdings) {
          for (const p of d.closes[h.ticker] ?? []) byDay.set(p.t, (byDay.get(p.t) ?? 0) + p.c * h.shares);
        }
        setHistory([...byDay.entries()].sort((a, b) => a[0] - b[0]).map(([t, v]) => ({ t, v })));
      })
      .catch(() => setHistory([]));
  }, [holdings, api]);

  // Restore persisted portfolio selection (tickers validated against holdings when used).
  useEffect(() => {
    try {
      const raw = localStorage.getItem("pf-analyst-selection");
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed) && parsed.length && parsed.every((x) => typeof x === "string")) setPfSelection(parsed);
      }
    } catch { /* ignore */ }
  }, []);

  const holdingTickers = useMemo(() => holdings.map((h) => h.ticker), [holdings]);
  const pfSelected = useMemo(
    () => (pfSelection === null ? holdingTickers : holdingTickers.filter((t) => pfSelection.includes(t))),
    [pfSelection, holdingTickers]
  );
  const pfAllSelected = pfSelection === null || pfSelected.length === holdingTickers.length;

  const setPfSel = useCallback((sel: string[] | null) => {
    setPfSelection(sel);
    setPfShow(20);
    try {
      if (sel === null) localStorage.removeItem("pf-analyst-selection");
      else localStorage.setItem("pf-analyst-selection", JSON.stringify(sel));
    } catch { /* ignore */ }
  }, []);

  const togglePfTicker = (t: string) => {
    if (pfSelection === null) { setPfSel([t]); return; } // narrow from All to this stock
    const next = pfSelection.includes(t) ? pfSelection.filter((x) => x !== t) : [...pfSelection, t];
    if (!next.length || holdingTickers.every((x) => next.includes(x))) setPfSel(null);
    else setPfSel(next);
  };

  // Fetch analyst coverage for selected portfolio tickers in ONE lean batch
  // request (only the fields the grids render), with a 30m client cache.
  // Cached tickers render immediately; the rest show skeleton rows.
  // Server also caches per ticker (6h), so this stays gentle on sources.
  useEffect(() => {
    if (tab !== "portfolio" || !pfSelected.length) return;
    const want = pfSelected.filter((t) => {
      const hit = pfCache.current.get(t);
      if (hit && Date.now() - hit.at < 30 * 60_000) {
        if (!pfInsights[t]) setPfInsights((p) => ({ ...p, [t]: hit.data }));
        return false;
      }
      return !pfInflight.current.has(t);
    });
    if (!want.length) return;
    let cancelled = false;
    for (const t of want) pfInflight.current.add(t);
    setPfLoading((p) => ({ ...p, ...Object.fromEntries(want.map((t) => [t, true])) }));
    api(`/api/insights/batch?tickers=${want.join(",")}`)
      .then((d) => {
        const items = (d.items ?? []) as CoverageItem[];
        for (const item of items) pfCache.current.set(item.ticker, { at: Date.now(), data: item });
        if (cancelled) return;
        setPfInsights((p) => ({ ...p, ...Object.fromEntries(items.map((i) => [i.ticker, i])) }));
        setPfErrors((p) => {
          const n = { ...p };
          for (const i of items) delete n[i.ticker];
          return n;
        });
      })
      .catch((e) => {
        if (cancelled) return;
        const message = e instanceof Error ? e.message : "Failed to load";
        setPfErrors((p) => ({ ...p, ...Object.fromEntries(want.map((t) => [t, message])) }));
      })
      .finally(() => {
        for (const t of want) pfInflight.current.delete(t);
        if (!cancelled) setPfLoading((p) => ({ ...p, ...Object.fromEntries(want.map((t) => [t, false])) }));
      });
    return () => { cancelled = true; };
    // pfInsights intentionally excluded: cache check above seeds state without refetching.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, pfSelected, pfNonce, api]);

  const refreshPf = () => {
    for (const t of pfSelected) pfCache.current.delete(t);
    setPfNonce((n) => n + 1);
  };

  const holdingOf = (t: string) => holdings.find((h) => h.ticker === t);
  const selQuote = quotes[selected];

  const portfolio = useMemo(() => {
    let value = 0, today = 0, cost = 0, earned = 0, earnedBase = 0, noCost = 0;
    const rows = holdings.map((h) => {
      const q = quotes[h.ticker];
      const price = q?.price ?? 0;
      const v = price * h.shares;
      const t = q ? q.change * h.shares : 0;
      const c = h.avgCost != null ? h.avgCost * h.shares : null;
      const e = c != null ? v - c : null;
      value += v; today += t;
      if (c != null && e != null) { cost += c; earned += e; earnedBase += c; } else noCost++;
      return { h, q, price, value: v, today: t, cost: c, earned: e, earnedPct: c ? ((e ?? 0) / c) * 100 : null };
    });
    const sorted = [...rows].sort((a, b) => (b.earnedPct ?? -Infinity) - (a.earnedPct ?? -Infinity));
    return {
      rows, value, today, cost, earned,
      earnedPct: earnedBase ? (earned / earnedBase) * 100 : null,
      noCost, best: sorted[0], weakest: sorted[sorted.length - 1],
    };
  }, [holdings, quotes]);

  const sortedWatch = useMemo(() => {
    const rows = watchlist.map((t) => ({ t, q: quotes[t] }));
    const val = (r: (typeof rows)[number]) => {
      switch (sort.key) {
        case "price": return r.q?.price ?? -Infinity;
        case "change": return r.q?.changePct ?? -Infinity;
        case "upside": return r.q?.analyst?.upsidePct ?? -Infinity;
        default: return r.t;
      }
    };
    return rows.sort((a, b) => {
      const va = val(a), vb = val(b);
      return (typeof va === "string" ? va.localeCompare(vb as string) : (va as number) - (vb as number)) * sort.dir;
    });
  }, [watchlist, quotes, sort]);

  // --- Portfolio analyst coverage (selected stocks) ---
  const pfFeed = useMemo(() => {
    const rows = pfSelected.flatMap((t) =>
      (pfInsights[t]?.actions ?? []).map((a) => ({ ...a, ticker: t }))
    );
    return rows.sort((a, b) => b.date - a.date);
  }, [pfSelected, pfInsights]);

  const pfConsensus = useMemo(() => {
    const rows = pfSelected.map((t) => {
      const ins = pfInsights[t];
      const price = quotes[t]?.price ?? null;
      const avgTarget = ins?.avgTarget ?? quotes[t]?.analyst?.avgTarget ?? null;
      const upside = avgTarget != null && price ? ((avgTarget - price) / price) * 100 : null;
      const latest = ins?.latestRatingAt ?? null;
      return { t, price, overall: ins?.overall ?? null, avgTarget, upside, latest };
    });
    if (pfSort === "upside") rows.sort((a, b) => (b.upside ?? -Infinity) - (a.upside ?? -Infinity));
    else if (pfSort === "recent") rows.sort((a, b) => (b.latest ?? -Infinity) - (a.latest ?? -Infinity));
    else rows.sort((a, b) => a.t.localeCompare(b.t));
    return rows;
  }, [pfSelected, pfInsights, quotes, pfSort]);

  const pfEarnings = useMemo(() => {
    return pfSelected
      .map((t) => {
        const e = pfInsights[t]?.earnings;
        return e ? { t, date: e.date, sources: e.sources, url: e.url } : null;
      })
      .filter((x): x is NonNullable<typeof x> => x != null)
      .sort((a, b) => a.date - b.date);
  }, [pfSelected, pfInsights]);

  const pfAnyLoading = pfSelected.some((t) => pfLoading[t]);

  const pfTargetWatch = useMemo(
    () => pfConsensus.filter((r) => r.upside != null && r.upside <= 5),
    [pfConsensus]
  );

  const triggered = alerts.filter((a) => a.triggeredAt);
  const initialCount = Math.max(10, Math.round((ZOOMS.find(([z]) => z === zoom)?.[1] ?? 365) * (BARS_PER_DAY[tf] ?? 1)));

  async function act(fn: () => Promise<void>) {
    try { setMsg(""); await fn(); } catch (e) { setMsg(e instanceof Error ? e.message : "Failed"); }
  }
  const refreshAll = async () => { const d = await loadMe(); await loadQuotes([...new Set([...d.watchlist, ...d.holdings.map((h: Holding) => h.ticker)])]); };

  const extCell = (q?: QuoteX) =>
    q?.extended ? (
      <div className="ext">
        {sessionLabel(q.extended.session)} {fmt$(q.extended.price)}{" "}
        <span className={cls(q.extended.change)}>{fmtPct(q.extended.changePct)}</span>
        <span className="muted"> · {new Date(q.extended.lastBarTime).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</span>
      </div>
    ) : null;

  return (
    <div className="wrap">
      <header className="topbar">
        <div>
          <h1>Watchlist Dashboard</h1>
          <div className="muted small">
            {selQuote ? sessionLabel(selQuote.session) : ""} · Quotes may be delayed · Extended-hours prices are display-only
          </div>
        </div>
        <div className="row">
          <span className="muted">{userName}{devMode ? " (dev bypass)" : ""}</span>
          {!devMode && <button onClick={() => signOut()}>Sign out</button>}
        </div>
      </header>

      {triggered.length > 0 && (
        <div className="banner">
          🔔 {triggered.map((a) => `${a.ticker} ${a.direction} ${fmt$(a.price)}`).join(" · ")} — alert triggered (in-app only)
        </div>
      )}
      {msg && <div className="banner error">{msg}</div>}
      {toast && <div className="banner">{toast}</div>}

      <nav className="tabs">
        <button className={tab === "dashboard" ? "active" : ""} onClick={() => setTab("dashboard")}>
          Dashboard <span className="muted">{watchlist.length} tickers</span>
        </button>
        <button className={tab === "portfolio" ? "active" : ""} onClick={() => setTab("portfolio")}>
          Portfolio <span className="muted">{fmt$(portfolio.value)} <span className={cls(portfolio.today)}>{fmtPct(portfolio.value ? (portfolio.today / (portfolio.value - portfolio.today || 1)) * 100 : 0)}</span></span>
        </button>
      </nav>

      {tab === "dashboard" && (
        <>
          <section className="card">
            <div className="row spread">
              <h2>Watchlist</h2>
              <label className="small muted">
                <input type="checkbox" checked={showCost} onChange={(e) => setShowCost(e.target.checked)} /> average-cost line
              </label>
            </div>
            <form
              className="row"
              onSubmit={(e) => { e.preventDefault(); act(async () => {
                const t = newTicker.trim().toUpperCase(); if (!t) return;
                await api("/api/watchlist", { method: "POST", body: JSON.stringify({ ticker: t }) });
                setNewTicker(""); await refreshAll(); setSelected(t);
              }); }}
            >
              <input value={newTicker} onChange={(e) => setNewTicker(e.target.value)} placeholder="Add ticker, e.g. AAPL" />
              <button type="submit">Add</button>
            </form>
            <table>
              <thead>
                <tr>
                  {(["ticker", "price", "change", "upside"] as const).map((k) => (
                    <th key={k} onClick={() => setSort((s) => ({ key: k, dir: s.key === k ? (s.dir === 1 ? -1 : 1) : 1 }))} className="sortable">
                      {k === "ticker" ? "Ticker" : k === "price" ? "Price" : k === "change" ? "Day" : "Analyst upside"}{sort.key === k ? (sort.dir === 1 ? " ↑" : " ↓") : ""}
                    </th>
                  ))}
                  <th>Trend</th><th>Analysts</th><th></th>
                </tr>
              </thead>
              <tbody>
                {sortedWatch.map(({ t, q }) => (
                  <tr key={t} className={t === selected ? "selected" : ""} onClick={() => setSelected(t)}>
                    <td><strong>{t}</strong><div className="muted small">{q?.name ?? ""}</div></td>
                    <td>{fmt$(q?.price)}{extCell(q)}</td>
                    <td className={q ? cls(q.change) : ""}>{q ? `${fmt$(q.change)} (${fmtPct(q.changePct)})` : "…"}</td>
                    <td>{q?.analyst?.upsidePct != null ? <span className={cls(q.analyst.upsidePct)}>{fmtPct(q.analyst.upsidePct)}</span> : "—"}</td>
                    <td>{q && <Sparkline q={q} avgCost={holdingOf(t)?.avgCost ?? null} showCost={showCost} />}</td>
                    <td className="small">
                      {q?.analyst ? <>
                        <AnalystPill label={q.analyst.consensus} score={q.analyst.score} />
                        <MiniSpectrum score={q.analyst.score} />
                        {q.analyst.avgTarget ? <div className="muted small">target {fmt$(q.analyst.avgTarget)} ({fmt$(q.analyst.lowTarget)}–{fmt$(q.analyst.highTarget)})</div> : null}
                      </> : <span className="muted">Analysts loading…</span>}
                    </td>
                    <td className="row" onClick={(e) => e.stopPropagation()}>
                      <button title="Price alert" onClick={() => setAlertForm({ ticker: t, direction: "above", price: q ? q.price.toFixed(2) : "" })}>🔔</button>
                      <button title="Remove" onClick={() => act(async () => { await api(`/api/watchlist?ticker=${t}`, { method: "DELETE" }); await refreshAll(); })}>✕</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>

          <section className="card">
            <div className="row spread wrapflex">
              <div>
                <h2>{selected} {selQuote && <span className="muted small">{selQuote.name}</span>}</h2>
                {selQuote && (
                  <div>
                    <strong className="big">{fmt$(selQuote.price)}</strong>{" "}
                    <span className={cls(selQuote.change)}>{fmt$(selQuote.change)} ({fmtPct(selQuote.changePct)})</span>
                    <span className="muted small"> · {sessionLabel(selQuote.session)} · {new Date(selQuote.marketTime).toLocaleString()}</span>
                    {extCell(selQuote)}
                  </div>
                )}
              </div>
              <button onClick={() => setExpanded((x) => !x)}>{expanded ? "Shrink" : "Expand"}</button>
            </div>
            <div className="row wrapflex">
              <span className="muted small">Candle</span>
              {TFS.map((x) => <button key={x} className={tf === x ? "chip active" : "chip"} onClick={() => setTf(x)}>{x}</button>)}
              <span className="muted small" style={{ marginLeft: 12 }}>Zoom to</span>
              {ZOOMS.map(([z]) => <button key={z} className={zoom === z ? "chip active" : "chip"} onClick={() => setZoom(z)}>{z}</button>)}
            </div>
            <Chart
              candles={candles}
              avgCost={holdingOf(selected)?.avgCost ?? null}
              showCost={showCost}
              initialCount={initialCount}
              height={expanded ? 640 : 380}
              resetKey={`${selected}-${tf}-${zoom}`}
              ticker={selected}
              alerts={alerts.filter((a) => a.ticker === selected)}
              onCreateAlert={(price) => act(async () => {
                const cur = quotes[selected]?.price ?? price;
                const direction = price >= cur ? "above" : "below";
                await api("/api/alerts", { method: "POST", body: JSON.stringify({ ticker: selected, direction, price }) });
                await loadMe();
                setToast(`🔔 Alert set: ${selected} ${direction} ${fmt$(price)} — in-app only, checked while the site is open (no chat/push).`);
                setTimeout(() => setToast(null), 5000);
              })}
              onDeleteAlert={(id) => act(async () => {
                await api(`/api/alerts?id=${id}`, { method: "DELETE" });
                await loadMe();
                setToast("Alert deleted.");
                setTimeout(() => setToast(null), 3000);
              })}
              onMoveAlert={async (id, price) => {
                const cur = quotes[selected]?.price ?? price;
                const direction = price >= cur ? "above" : "below";
                try {
                  await api("/api/alerts", { method: "PATCH", body: JSON.stringify({ id, action: "price", price, direction }) });
                  await loadMe();
                  setToast(`🔔 Alert moved: ${selected} ${direction} ${fmt$(price)} — in-app only, checked while the site is open (no chat/push).`);
                  setTimeout(() => setToast(null), 5000);
                } catch (e) {
                  setMsg(e instanceof Error ? e.message : "Failed to move alert");
                  throw e; // keep the pending line so the user can retry/discard
                }
              }}
            />
            <div className="muted small">Drag to pan · drag price/time axes to stretch · pinch or Ctrl+scroll to zoom · shaded = extended hours · Indicators menu for gaps/FVG/RSI/MACD · drawing tools above the chart · hover/touch then tap the bell + button on the right edge to set an alert at that price · drag an alert line to move it, then ✓ to accept or ✕ to discard · click an alert line to delete it</div>
          </section>

          <section className="card">
            <h2>{selected} — analysts, earnings, news</h2>
            {!insights ? <p className="muted">Analysts loading…</p> : (
              <>
                <AnalystDirection insights={insights} price={selQuote?.price ?? null} />
                <p className="muted small">Sources ordered by the date they posted, newest first.</p>
                <div className="grid">
                  {insights.sources.map((s) => (
                    <div key={s.source} className="source">
                      <a href={s.url} target="_blank" rel="noreferrer">{s.source}</a>
                      <div className="small" style={{ fontWeight: 600 }}>
                        {s.postedAt != null
                          ? <>{s.dateLabel ?? "Posted"} {fmtDate(s.postedAt)} <span className="muted">({fmtAgo(s.postedAt)})</span></>
                          : <span className="muted">Date not published by source</span>}
                      </div>
                      {s.available ? (
                        <>
                          <div style={{ margin: "4px 0" }}><AnalystPill label={s.consensus ?? "—"} score={s.score} /></div>
                          <MiniSpectrum score={s.score} />
                          {s.avgTarget != null && <div className="small">Avg target {fmt$(s.avgTarget)}{s.lowTarget != null && <> · range {fmt$(s.lowTarget)}–{fmt$(s.highTarget)}</>}</div>}
                          {s.note && <div className="muted small">{s.note}</div>}
                        </>
                      ) : <div className="muted small">{s.note ?? "Unavailable"}</div>}
                    </div>
                  ))}
                </div>

                {insights.actions?.length ? (
                  <>
                    <h3>Latest analyst ratings — newest first</h3>
                    <ul className="analyst-actions">
                      {[...insights.actions].sort((a, b) => b.date - a.date).map((a, i) => (
                        <li key={i}>
                          <span className="action-date">{fmtDate(a.date)} <span className="muted">({fmtAgo(a.date)})</span></span>
                          <AnalystPill label={a.rating} score={a.score} />
                          <span>{a.firm}{a.analyst ? <span className="muted"> · {a.analyst}</span> : null}</span>
                          {a.action && <span className="muted small">{a.action}</span>}
                          {a.target != null && (
                            <span className="small">
                              target {a.prevTarget != null && a.prevTarget !== a.target ? <>{fmt$(a.prevTarget)} → </> : null}{fmt$(a.target)}
                            </span>
                          )}
                        </li>
                      ))}
                    </ul>
                    <p className="muted small">
                      Individual ratings via <a href={insights.actions[0].url} target="_blank" rel="noreferrer">StockAnalysis</a>, ordered by the date each was posted.
                    </p>
                  </>
                ) : null}
                <h3>Next earnings (estimate)</h3>
                {insights.earnings.length ? (
                  <ul>
                    {insights.earnings.map((e, i) => (
                      <li key={i}>{new Date(e.date).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric", year: "numeric" })} — <a href={e.url} target="_blank" rel="noreferrer">{e.source}</a></li>
                    ))}
                  </ul>
                ) : <p className="muted">No estimate available.</p>}
                {insights.earnings.length > 1 && <p className="muted small">Sources may disagree; treat as an estimate range.</p>}
                <h3>News</h3>
                <ul className="news">
                  {insights.news.map((n, i) => (
                    <li key={i}><a href={n.link} target="_blank" rel="noreferrer">{n.title}</a>
                      <span className="muted small"> {n.source}{n.publishedAt ? ` · ${new Date(n.publishedAt).toLocaleDateString()}` : ""}</span></li>
                  ))}
                </ul>
              </>
            )}
          </section>

          <section className="card">
            <h2>Price alerts</h2>
            <p className="muted small">Alerts banner inside this app only — no chat or push notification. Checked every minute while the site is open, against regular-session prices.</p>
            {alertForm && (
              <form className="row wrapflex" onSubmit={(e) => { e.preventDefault(); act(async () => {
                await api("/api/alerts", { method: "POST", body: JSON.stringify({ ticker: alertForm.ticker, direction: alertForm.direction, price: Number(alertForm.price) }) });
                setAlertForm(null); await loadMe();
              }); }}>
                <strong>{alertForm.ticker}</strong>
                <select value={alertForm.direction} onChange={(e) => setAlertForm({ ...alertForm, direction: e.target.value as "above" | "below" })}>
                  <option value="above">rises above</option><option value="below">falls below</option>
                </select>
                <input type="number" step="any" min="0" value={alertForm.price} onChange={(e) => setAlertForm({ ...alertForm, price: e.target.value })} />
                {[-10, -5, 5, 10].map((p) => (
                  <button type="button" key={p} className="chip" onClick={() => {
                    const base = quotes[alertForm.ticker]?.price ?? Number(alertForm.price);
                    setAlertForm({ ...alertForm, direction: p >= 0 ? "above" : "below", price: (base * (1 + p / 100)).toFixed(2) });
                  }}>{p > 0 ? "+" : ""}{p}%</button>
                ))}
                <button type="submit">Create alert</button>
                <button type="button" onClick={() => setAlertForm(null)}>Cancel</button>
              </form>
            )}
            <ul>
              {alerts.map((a) => (
                <li key={a.id} className="row">
                  <span>{a.ticker} {a.direction} {fmt$(a.price)}{a.triggeredAt ? ` — triggered ${new Date(a.triggeredAt).toLocaleString()}` : ""}</span>
                  {a.triggeredAt && <button onClick={() => act(async () => { await api("/api/alerts", { method: "PATCH", body: JSON.stringify({ id: a.id, action: "rearm" }) }); await loadMe(); })}>Re-arm</button>}
                  <button onClick={() => act(async () => { await api(`/api/alerts?id=${a.id}`, { method: "DELETE" }); await loadMe(); })}>Delete</button>
                </li>
              ))}
              {!alerts.length && <li className="muted">No alerts yet — use the 🔔 on a watchlist row.</li>}
            </ul>
          </section>
        </>
      )}

      {tab === "portfolio" && (
        <section className="card">
          <h2>Portfolio</h2>
          {holdings.length === 0 ? <p className="muted">Your portfolio is empty. Add your first holding below — it is visible only to your account.</p> : (
            <>
              <div className="grid stats">
                <div><div className="muted small">Total value</div><strong className="big">{fmt$(portfolio.value)}</strong></div>
                <div><div className="muted small">Today</div><strong className={cls(portfolio.today)}>{fmt$(portfolio.today)}</strong></div>
                <div><div className="muted small">Cost basis</div><strong>{fmt$(portfolio.cost)}</strong></div>
                <div><div className="muted small">Earned / lost</div>
                  <strong className={cls(portfolio.earned)}>{fmt$(portfolio.earned)} ({fmtPct(portfolio.earnedPct)})</strong></div>
                {portfolio.best?.earnedPct != null && <div><div className="muted small">Best</div>{portfolio.best.h.ticker} <span className="up">{fmtPct(portfolio.best.earnedPct)}</span></div>}
                {portfolio.weakest?.earnedPct != null && portfolio.weakest !== portfolio.best && <div><div className="muted small">Weakest</div>{portfolio.weakest.h.ticker} <span className={cls(portfolio.weakest.earnedPct)}>{fmtPct(portfolio.weakest.earnedPct)}</span></div>}
              </div>
              {portfolio.noCost > 0 && <p className="muted small">{portfolio.noCost} holding(s) without average cost count toward value and today&apos;s move, but not toward earned/lost.</p>}
              <div className="alloc">
                {portfolio.rows.map((r, i) => (
                  <div key={r.h.ticker} title={`${r.h.ticker} ${portfolio.value ? ((r.value / portfolio.value) * 100).toFixed(1) : 0}%`}
                    style={{ width: `${portfolio.value ? (r.value / portfolio.value) * 100 : 0}%`, background: `hsl(${(i * 67) % 360} 60% 45%)` }} />
                ))}
              </div>
              {history.length > 1 && (
                <>
                  <h3>Value history</h3>
                  <p className="muted small">Today&apos;s share counts at past daily closes — how current positions would have moved, not your actual past balance.</p>
                  <PortfolioGraph points={history} cost={portfolio.cost}
                    tiles={portfolio.rows.map((r) => ({ ticker: r.h.ticker, value: r.value, changePct: r.q?.changePct ?? null }))} />
                </>
              )}
              <table>
                <thead><tr><th>Ticker</th><th>Price</th><th>Shares</th><th>Value</th><th>Allocation</th><th>Today</th><th>Earned/lost</th><th></th></tr></thead>
                <tbody>
                  {portfolio.rows.map((r) => (
                    <Fragment key={r.h.ticker}>
                      <tr onClick={() => setOpenHolding(openHolding === r.h.ticker ? null : r.h.ticker)} className="sortable">
                        <td><strong>{r.h.ticker}</strong>{extCell(r.q)}</td>
                        <td>{fmt$(r.price)}</td><td>{r.h.shares}</td><td>{fmt$(r.value)}</td>
                        <td>{portfolio.value ? `${((r.value / portfolio.value) * 100).toFixed(1)}%` : "—"}</td>
                        <td className={cls(r.today)}>{fmt$(r.today)}</td>
                        <td>{r.earned != null ? <span className={cls(r.earned)}>{fmt$(r.earned)} ({fmtPct(r.earnedPct)})</span> : <span className="muted">no avg cost</span>}</td>
                        <td className="row" onClick={(e) => e.stopPropagation()}>
                          <button onClick={() => { setSelected(r.h.ticker); setTab("dashboard"); }}>Chart</button>
                          <button title="Price alert" onClick={() => { setTab("dashboard"); setAlertForm({ ticker: r.h.ticker, direction: "above", price: r.price.toFixed(2) }); }}>🔔</button>
                          <button onClick={() => act(async () => { await api(`/api/holdings?ticker=${r.h.ticker}`, { method: "DELETE" }); await refreshAll(); })}>✕</button>
                        </td>
                      </tr>
                      {openHolding === r.h.ticker && (
                        <tr key={`${r.h.ticker}-detail`}><td colSpan={8} className="small">
                          Avg cost {fmt$(r.h.avgCost)} · cost basis {fmt$(r.cost)} · per-share gain {r.h.avgCost != null ? fmt$(r.price - r.h.avgCost) : "—"}
                          {r.h.avgCost != null && <> · break-even distance {fmtPct(((r.h.avgCost - r.price) / r.price) * 100)}</>}
                          {" "}· day range {fmt$(r.q?.dayLow)}–{fmt$(r.q?.dayHigh)} · 52-week {fmt$(r.q?.fiftyTwoWeekLow)}–{fmt$(r.q?.fiftyTwoWeekHigh)}
                          {r.q?.analyst && <> · analysts <AnalystPill label={r.q.analyst.consensus} score={r.q.analyst.score} /></>}
                          {r.q?.analyst?.avgTarget != null && <> · target {fmt$(r.q.analyst.avgTarget)} (<span className={cls(r.q.analyst.upsidePct ?? 0)}>{fmtPct(r.q.analyst.upsidePct)} upside</span>)</>}
                        </td></tr>
                      )}
                    </Fragment>
                  ))}
                </tbody>
              </table>
            </>
          )}
          {holdings.length > 0 && (
            <div className="pf-coverage">
              <div className="row spread wrapflex" style={{ marginBottom: 0 }}>
                <h3 style={{ margin: 0 }}>Analyst coverage</h3>
                <button className="chip pf-refresh" onClick={refreshPf} disabled={pfAnyLoading}>
                  {pfAnyLoading ? <><span className="pf-spinner" aria-hidden="true" />Loading…</> : "Refresh"}
                </button>
              </div>
              <p className="muted small" style={{ margin: "4px 0 8px" }}>
                Pick which portfolio stocks to include — ratings, consensus, earnings and target watch below follow the selection.
              </p>
              <div className="pf-selector" role="group" aria-label="Select portfolio stocks">
                <button className={pfAllSelected ? "pf-chip active" : "pf-chip"} onClick={() => setPfSel(null)}>
                  All{pfAnyLoading && <span className="pf-chip-dot" aria-hidden="true" />}
                </button>
                {holdingTickers.map((t) => (
                  <button key={t} aria-pressed={!pfAllSelected && pfSelected.includes(t)}
                    className={!pfAllSelected && pfSelected.includes(t) ? "pf-chip active" : "pf-chip"}
                    onClick={() => togglePfTicker(t)}>
                    {t}{pfLoading[t] && <span className="pf-chip-dot" aria-hidden="true" />}
                  </button>
                ))}
                <span className="muted small pf-count">{pfSelected.length} of {holdingTickers.length} selected</span>
              </div>

              <h4 className="pf-h">Latest analyst ratings</h4>
              <div className="pf-grid" role="table" aria-label="Latest analyst ratings">
                <div className="pf-grid-row pf-grid-feed pf-grid-head" role="row">
                  <span className="c-date">Date</span>
                  <span className="c-ticker">Ticker</span>
                  <span className="c-rating">Rating</span>
                  <span className="c-firm">Firm / Analyst</span>
                  <span className="c-action">Action</span>
                  <span className="c-target num">Target</span>
                  <span className="c-upside num">Upside</span>
                </div>
                {pfFeed.slice(0, pfShow).map((a, i) => {
                  const price = quotes[a.ticker]?.price;
                  const upside = a.target != null && price ? ((a.target - price) / price) * 100 : null;
                  return (
                    <div key={`${a.ticker}-${a.date}-${a.firm}-${i}`} className="pf-grid-row pf-grid-feed" role="row">
                      <span className="c-date">{fmtDate(a.date)} <span className="muted pf-ago">({fmtAgo(a.date)})</span></span>
                      <span className="c-ticker">
                        <button className="pf-ticker" title={`Open ${a.ticker} chart`}
                          onClick={() => { setSelected(a.ticker); setTab("dashboard"); }}>{a.ticker}</button>
                      </span>
                      <span className="c-rating"><AnalystPill label={a.rating} score={a.score} /></span>
                      <span className="c-firm pf-ellipsis" title={`${a.firm}${a.analyst ? ` · ${a.analyst}` : ""}`}>
                        {a.firm}{a.analyst ? <span className="muted"> · {a.analyst}</span> : null}
                      </span>
                      <span className="c-action muted">{a.action ?? "—"}</span>
                      <span className="c-target num">
                        {a.target != null
                          ? <>{a.prevTarget != null && a.prevTarget !== a.target ? <span className="muted">{fmt$(a.prevTarget)} → </span> : null}{fmt$(a.target)}</>
                          : <span className="muted">—</span>}
                      </span>
                      <span className={`c-upside num ${upside != null ? cls(upside) : "muted"}`}>{upside != null ? fmtPct(upside) : "—"}</span>
                    </div>
                  );
                })}
                {pfAnyLoading && (
                  <GridSkeleton gridClass="pf-grid-feed" rows={pfFeed.length ? 2 : 5}
                    cellClasses={["c-date", "c-ticker", "c-rating", "c-firm", "c-action", "c-target num", "c-upside num"]} />
                )}
              </div>
              {!pfFeed.length && !pfAnyLoading && (
                <p className="muted small">No dated analyst ratings found for the selected stocks.</p>
              )}
              {pfFeed.length > pfShow && (
                <button className="chip" style={{ marginTop: 8 }} onClick={() => setPfShow((n) => n + 20)}>
                  Show more ({pfFeed.length - pfShow} older)
                </button>
              )}
              {pfSelected.filter((t) => !pfLoading[t] && (pfErrors[t] || (pfInsights[t] && !pfInsights[t].actions?.length))).map((t) => (
                <p key={t} className="muted small" style={{ margin: "2px 0" }}>
                  {t}: {pfErrors[t] ? `couldn't load (${pfErrors[t]})` : "no individual dated ratings published by the source"}
                </p>
              ))}

              <div className="row spread wrapflex" style={{ marginBottom: 0 }}>
                <h4 className="pf-h">Consensus snapshot</h4>
                <span className="row" style={{ gap: 4 }}>
                  {(["upside", "recent", "ticker"] as const).map((k) => (
                    <button key={k} className={pfSort === k ? "chip active" : "chip"} onClick={() => setPfSort(k)}>
                      {k === "upside" ? "Upside" : k === "recent" ? "Latest rating" : "Ticker"}
                    </button>
                  ))}
                </span>
              </div>
              <div className="pf-grid" role="table" aria-label="Consensus snapshot">
                <div className="pf-grid-row pf-grid-cons pf-grid-head" role="row">
                  <span className="c-ticker">Ticker</span>
                  <span className="c-direction">Direction</span>
                  <span className="c-target num">Avg target</span>
                  <span className="c-upside num">Upside</span>
                  <span className="c-latest">Latest rating</span>
                  <span className="c-flag">Flag</span>
                </div>
                {pfConsensus.map((r) => {
                  const pending = pfLoading[r.t] && !pfInsights[r.t];
                  return (
                    <div key={r.t} className="pf-grid-row pf-grid-cons" role="row">
                      <span className="c-ticker">
                        <button className="pf-ticker" title={`Open ${r.t} chart`}
                          onClick={() => { setSelected(r.t); setTab("dashboard"); }}>{r.t}</button>
                      </span>
                      <span className="c-direction">
                        {pending ? <span className="skel-bar" style={{ width: "78%" }} />
                          : r.overall ? <><AnalystPill label={r.overall.label} score={r.overall.score} /><MiniSpectrum score={r.overall.score} /></>
                          : <span className="muted small">no consensus</span>}
                      </span>
                      <span className="c-target num">
                        {pending ? <span className="skel-bar" style={{ width: "62%" }} />
                          : r.avgTarget != null ? fmt$(r.avgTarget) : <span className="muted">—</span>}
                      </span>
                      <span className={`c-upside num ${r.upside != null && !pending ? cls(r.upside) : "muted"}`}>
                        {pending ? <span className="skel-bar" style={{ width: "70%" }} />
                          : r.upside != null ? fmtPct(r.upside) : "—"}
                      </span>
                      <span className="c-latest muted">
                        {pending ? <span className="skel-bar" style={{ width: "84%" }} />
                          : r.latest ? <>{fmtDate(r.latest)} <span className="pf-ago">({fmtAgo(r.latest)})</span></> : "no dated rating"}
                      </span>
                      <span className="c-flag">
                        {!pending && r.upside != null && r.upside <= 5 && (
                          <span className="pf-flag">{r.upside < 0 ? "above target" : "near target"}</span>
                        )}
                      </span>
                    </div>
                  );
                })}
              </div>

              <div className="pf-cols">
                <div>
                  <h4 className="pf-h">Upcoming earnings</h4>
                  <div className="pf-grid" role="table" aria-label="Upcoming earnings">
                    <div className="pf-grid-row pf-grid-earn pf-grid-head" role="row">
                      <span className="c-ticker">Ticker</span>
                      <span className="c-date">Date</span>
                      <span className="c-in num">In</span>
                      <span className="c-notes">Notes</span>
                    </div>
                    {pfEarnings.map((e) => {
                      const days = Math.ceil((e.date - Date.now()) / 86_400_000);
                      return (
                        <div key={e.t} className="pf-grid-row pf-grid-earn" role="row">
                          <span className="c-ticker">
                            <button className="pf-ticker" onClick={() => { setSelected(e.t); setTab("dashboard"); }}>{e.t}</button>
                          </span>
                          <span className="c-date">
                            {new Date(e.date).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone: "UTC" })}
                          </span>
                          <span className="c-in num">{days <= 0 ? "today" : days === 1 ? "1d" : `${days}d`}</span>
                          <span className="c-notes muted">{e.sources > 1 ? "sources may differ" : "estimate"}</span>
                        </div>
                      );
                    })}
                    {pfAnyLoading && !pfEarnings.length && (
                      <GridSkeleton gridClass="pf-grid-earn" rows={3}
                        cellClasses={["c-ticker", "c-date", "c-in num", "c-notes"]} />
                    )}
                  </div>
                  {!pfEarnings.length && !pfAnyLoading && (
                    <p className="muted small">No upcoming earnings estimates for the selected stocks.</p>
                  )}
                </div>
                <div>
                  <h4 className="pf-h">Target watch</h4>
                  <div className="pf-grid" role="table" aria-label="Target watch">
                    <div className="pf-grid-row pf-grid-watch pf-grid-head" role="row">
                      <span className="c-ticker">Ticker</span>
                      <span className="c-price num">Price</span>
                      <span className="c-target num">Avg target</span>
                      <span className="c-upside num">Upside</span>
                      <span className="c-flag">Flag</span>
                    </div>
                    {pfTargetWatch.map((r) => (
                      <div key={r.t} className="pf-grid-row pf-grid-watch" role="row">
                        <span className="c-ticker">
                          <button className="pf-ticker" onClick={() => { setSelected(r.t); setTab("dashboard"); }}>{r.t}</button>
                        </span>
                        <span className="c-price num">{fmt$(r.price)}</span>
                        <span className="c-target num">{fmt$(r.avgTarget)}</span>
                        <span className={`c-upside num ${cls(r.upside ?? 0)}`}>{fmtPct(r.upside)}</span>
                        <span className="c-flag">
                          <span className="pf-flag">{(r.upside ?? 0) < 0 ? "above target" : "near target"}</span>
                        </span>
                      </div>
                    ))}
                    {pfAnyLoading && !pfTargetWatch.length && (
                      <GridSkeleton gridClass="pf-grid-watch" rows={2}
                        cellClasses={["c-ticker", "c-price num", "c-target num", "c-upside num", "c-flag"]} />
                    )}
                  </div>
                  {!pfTargetWatch.length && !pfAnyLoading && (
                    <p className="muted small">No selected stock is within 5% of its average analyst target.</p>
                  )}
                </div>
              </div>
              <p className="muted small" style={{ marginTop: 10 }}>
                Individual ratings via StockAnalysis, newest first, dates as published. Overall direction is a plain average of available sources, which count different analysts over different windows. Not investment advice.
              </p>
            </div>
          )}
          <h3>Add / update holding</h3>
          <form className="row wrapflex" onSubmit={(e) => { e.preventDefault(); act(async () => {
            await api("/api/holdings", { method: "POST", body: JSON.stringify({
              ticker: holdingForm.ticker.trim().toUpperCase(), shares: Number(holdingForm.shares),
              avgCost: holdingForm.avgCost === "" ? null : Number(holdingForm.avgCost),
            }) });
            setHoldingForm({ ticker: "", shares: "", avgCost: "" }); await refreshAll();
          }); }}>
            <input placeholder="Ticker" value={holdingForm.ticker} onChange={(e) => setHoldingForm({ ...holdingForm, ticker: e.target.value })} required />
            <input placeholder="Shares" type="number" step="any" min="0" value={holdingForm.shares} onChange={(e) => setHoldingForm({ ...holdingForm, shares: e.target.value })} required />
            <input placeholder="Avg cost (optional)" type="number" step="any" min="0" value={holdingForm.avgCost} onChange={(e) => setHoldingForm({ ...holdingForm, avgCost: e.target.value })} />
            <button type="submit">Save holding</button>
          </form>
        </section>
      )}
      <footer className="muted small">Market data: Yahoo Finance (may be delayed). Analysts: TradingView, Zacks, StockAnalysis, MarketBeat, TipRanks. Not investment advice.</footer>
    </div>
  );
}

function HistoryChart({ points, cost }: { points: { t: number; v: number }[]; cost: number }) {
  const W = 720, H = 180;
  const [hover, setHover] = useState<number | null>(null);
  const vs = points.map((p) => p.v);
  let lo = Math.min(...vs, cost || Infinity), hi = Math.max(...vs, cost || -Infinity);
  const pad = (hi - lo) * 0.08 || 1; lo -= pad; hi += pad;
  const X = (i: number) => (i / (points.length - 1)) * W;
  const Y = (v: number) => H - ((v - lo) / (hi - lo)) * H;
  const onMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const frac = (e.clientX - rect.left) / rect.width;
    setHover(Math.min(points.length - 1, Math.max(0, Math.round(frac * (points.length - 1)))));
  };
  const hp = hover != null ? points[hover] : null;
  return (
    <div style={{ position: "relative" }}>
      <svg viewBox={`0 0 ${W} ${H}`} style={{ width: "100%", height: "auto", display: "block", touchAction: "pan-y" }}
        onPointerMove={onMove} onPointerDown={onMove}
        onPointerLeave={() => setHover(null)}
        onPointerUp={(e) => { if (e.pointerType !== "mouse") setHover(null); }}>
        {cost > 0 && <line x1={0} x2={W} y1={Y(cost)} y2={Y(cost)} stroke="#bc8cff" strokeDasharray="6 4" />}
        <polyline points={points.map((p, i) => `${X(i)},${Y(p.v)}`).join(" ")} fill="none" stroke="#58a6ff" strokeWidth={2} />
        <text x={4} y={14} fill="#8b949e" fontSize={12}>{fmt$(hi)}</text>
        <text x={4} y={H - 4} fill="#8b949e" fontSize={12}>{fmt$(lo)}</text>
        {cost > 0 && <text x={W - 130} y={Y(cost) - 6} fill="#bc8cff" fontSize={12}>cost basis {fmt$(cost)}</text>}
        {hp && hover != null && (
          <>
            <line x1={X(hover)} x2={X(hover)} y1={0} y2={H} stroke="rgba(139,148,158,0.45)" strokeDasharray="4 4" />
            <line x1={0} x2={W} y1={Y(hp.v)} y2={Y(hp.v)} stroke="rgba(139,148,158,0.45)" strokeDasharray="4 4" />
            <circle cx={X(hover)} cy={Y(hp.v)} r={3.5} fill="#58a6ff" stroke="#0d1117" strokeWidth={1.5} />
          </>
        )}
      </svg>
      {hp && (
        <div className="chart-readout">
          <span className="muted">{new Date(hp.t * 1000).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" })}&nbsp;&nbsp;</span>
          <strong>{fmt$(hp.v)}</strong>
        </div>
      )}
    </div>
  );
}

interface TreemapTile { ticker: string; value: number; changePct: number | null }

/**
 * Portfolio value-history graph. Easter egg: triple-click / triple-tap
 * toggles it into an S&P-style treemap heatmap — tile size = holding value,
 * colour = today's % move — and triple-clicking again toggles back.
 */
function PortfolioGraph({ points, cost, tiles }: { points: { t: number; v: number }[]; cost: number; tiles: TreemapTile[] }) {
  const [heatmap, setHeatmap] = useState(false);
  const clicks = useRef<number[]>([]);
  const onClick = (e: React.MouseEvent) => {
    const now = Date.now();
    clicks.current = [...clicks.current.filter((t) => now - t < 550), now];
    if (clicks.current.length >= 3) {
      clicks.current = [];
      e.preventDefault();
      setHeatmap((h) => !h);
    }
  };
  return (
    <div onClick={onClick} style={{ userSelect: "none", WebkitUserSelect: "none" }}>
      <div key={heatmap ? "heat" : "line"} className="pf-graph-swap">
        {heatmap ? <PortfolioTreemap tiles={tiles} /> : <HistoryChart points={points} cost={cost} />}
      </div>
    </div>
  );
}

/** Squarified treemap layout: rectangles sized by value inside W x H. */
function squarify(tiles: TreemapTile[], W: number, H: number) {
  const items = tiles.filter((t) => t.value > 0).sort((a, b) => b.value - a.value);
  const total = items.reduce((sum, t) => sum + t.value, 0);
  if (!total) return [];
  const scaled = items.map((t) => ({ ...t, area: (t.value / total) * W * H }));
  const rects: (TreemapTile & { x: number; y: number; w: number; h: number })[] = [];
  let x = 0, y = 0, w = W, h = H;
  let row: typeof scaled = [];
  const worst = (r: typeof scaled, side: number) => {
    const sum = r.reduce((s2, t) => s2 + t.area, 0);
    return Math.max(...r.map((t) => Math.max((side * side * t.area) / (sum * sum), (sum * sum) / (side * side * t.area))));
  };
  const layoutRow = () => {
    const sum = row.reduce((s2, t) => s2 + t.area, 0);
    if (w >= h) {
      const rw = sum / h;
      let cy = y;
      for (const t of row) { const rh = t.area / rw; rects.push({ ...t, x, y: cy, w: rw, h: rh }); cy += rh; }
      x += rw; w -= rw;
    } else {
      const rh = sum / w;
      let cx = x;
      for (const t of row) { const rw = t.area / rh; rects.push({ ...t, x: cx, y, w: rw, h: rh }); cx += rw; }
      y += rh; h -= rh;
    }
    row = [];
  };
  for (const t of scaled) {
    const side = Math.min(w, h);
    if (row.length && worst([...row, t], side) > worst(row, side)) layoutRow();
    row.push(t);
  }
  if (row.length) layoutRow();
  return rects;
}

/** Red (down) / grey (flat) / green (up), saturating around +/-4% today. */
function heatColor(pct: number | null): string {
  if (pct == null || !Number.isFinite(pct)) return "#2d333b";
  const t = Math.min(1, Math.abs(pct) / 4);
  const from = [45, 51, 59];
  const to = pct >= 0 ? [22, 128, 57] : [185, 32, 32];
  const c = from.map((v, i) => Math.round(v + (to[i] - v) * t));
  return `rgb(${c[0]},${c[1]},${c[2]})`;
}

function PortfolioTreemap({ tiles }: { tiles: TreemapTile[] }) {
  const W = 720, H = 180;
  const total = tiles.reduce((sum, t) => sum + Math.max(0, t.value), 0);
  const rects = squarify(tiles, W, H);
  if (!rects.length) return <p className="muted small">No priced holdings to show.</p>;
  return (
    <svg viewBox={`0 0 ${W} ${H}`} style={{ width: "100%", height: "auto", display: "block" }}
      role="img" aria-label="Portfolio heatmap: tile size is holding value, colour is today's move">
      {rects.map((r) => {
        const alloc = total ? (r.value / total) * 100 : 0;
        const showMain = r.w >= 54 && r.h >= 34;
        const showDetail = r.w >= 118 && r.h >= 62;
        return (
          <g key={r.ticker}>
            <rect x={r.x + 1} y={r.y + 1} width={Math.max(0, r.w - 2)} height={Math.max(0, r.h - 2)}
              rx={3} fill={heatColor(r.changePct)} stroke="#0d1117" strokeWidth={1}>
              <title>{`${r.ticker} · ${fmt$(r.value)} (${alloc.toFixed(1)}% of portfolio) · today ${fmtPct(r.changePct)}`}</title>
            </rect>
            {showMain && (
              <>
                <text x={r.x + r.w / 2} y={r.y + r.h / 2 - (showDetail ? 12 : 2)} textAnchor="middle"
                  fill="#fff" fontSize={showDetail ? 16 : 13} fontWeight={700}
                  style={{ textShadow: "0 1px 2px rgba(0,0,0,0.55)" }}>{r.ticker}</text>
                <text x={r.x + r.w / 2} y={r.y + r.h / 2 + (showDetail ? 6 : 13)} textAnchor="middle"
                  fill="rgba(255,255,255,0.92)" fontSize={11.5}
                  style={{ textShadow: "0 1px 2px rgba(0,0,0,0.55)" }}>{fmtPct(r.changePct)}</text>
                {showDetail && (
                  <text x={r.x + r.w / 2} y={r.y + r.h / 2 + 23} textAnchor="middle"
                    fill="rgba(255,255,255,0.8)" fontSize={11}>
                    {fmt$(r.value)} · {alloc.toFixed(1)}%
                  </text>
                )}
              </>
            )}
          </g>
        );
      })}
    </svg>
  );
}
