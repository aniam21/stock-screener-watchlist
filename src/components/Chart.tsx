"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import type { Candle } from "@/lib/types";

interface View { start: number; count: number; priceScale: number; priceShift: number }
interface Pt { t: number; p: number }
type Tool = "cursor" | "trend" | "ray" | "hline" | "rect" | "fib" | "measure";
interface Drawing { id: string; type: Exclude<Tool, "cursor">; a: Pt; b: Pt }
interface Indicators {
  gaps: boolean; fvg: boolean; ma20: boolean; ma50: boolean; ma200: boolean;
  ema20: boolean; bb: boolean; vwap: boolean; rsi: boolean; macd: boolean;
  sr: boolean; volume: boolean;
}
const DEFAULT_IND: Indicators = {
  gaps: false, fvg: false, ma20: true, ma50: true, ma200: false, ema20: false,
  bb: false, vwap: false, rsi: false, macd: false, sr: false, volume: true,
};
const IND_LABELS: [keyof Indicators, string][] = [
  ["gaps", "Gaps (unfilled)"], ["fvg", "Fair value gaps (FVG)"],
  ["ma20", "MA 20"], ["ma50", "MA 50"], ["ma200", "MA 200"], ["ema20", "EMA 20"],
  ["bb", "Bollinger Bands (20, 2σ)"], ["vwap", "VWAP (anchored to view)"],
  ["sr", "Auto support / resistance"], ["volume", "Volume"],
  ["rsi", "RSI (14) panel"], ["macd", "MACD (12,26,9) panel"],
];
const TOOLS: [Tool, string, string][] = [
  ["cursor", "↖", "Cursor / pan (click a drawing to select, drag to move)"],
  ["trend", "╱", "Trendline"],
  ["ray", "➚", "Ray (extended line)"],
  ["hline", "―", "Horizontal line (support/resistance)"],
  ["rect", "▭", "Zone / rectangle (supply-demand)"],
  ["fib", "ƒ", "Fibonacci retracement"],
  ["measure", "↔", "Measure (% move + bars)"],
];
const FIB_LEVELS = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1];

/* ---------- indicator math (from loaded candles only) ---------- */
function sma(c: Candle[], period: number): (number | null)[] {
  const out: (number | null)[] = new Array(c.length).fill(null);
  let sum = 0;
  for (let i = 0; i < c.length; i++) {
    sum += c[i].c;
    if (i >= period) sum -= c[i - period].c;
    if (i >= period - 1) out[i] = sum / period;
  }
  return out;
}
function emaSeries(vals: number[], period: number): (number | null)[] {
  const out: (number | null)[] = new Array(vals.length).fill(null);
  if (vals.length < period) return out;
  const k = 2 / (period + 1);
  let e = vals.slice(0, period).reduce((a, b) => a + b, 0) / period;
  out[period - 1] = e;
  for (let i = period; i < vals.length; i++) { e = vals[i] * k + e * (1 - k); out[i] = e; }
  return out;
}
function bollinger(c: Candle[], period = 20, mult = 2) {
  const mid = sma(c, period);
  const up: (number | null)[] = new Array(c.length).fill(null);
  const dn: (number | null)[] = new Array(c.length).fill(null);
  for (let i = period - 1; i < c.length; i++) {
    const m = mid[i]!;
    let v = 0;
    for (let j = i - period + 1; j <= i; j++) v += (c[j].c - m) ** 2;
    const sd = Math.sqrt(v / period);
    up[i] = m + mult * sd; dn[i] = m - mult * sd;
  }
  return { mid, up, dn };
}
function rsiSeries(c: Candle[], period = 14): (number | null)[] {
  const out: (number | null)[] = new Array(c.length).fill(null);
  if (c.length <= period) return out;
  let gain = 0, loss = 0;
  for (let i = 1; i <= period; i++) {
    const d = c[i].c - c[i - 1].c;
    if (d > 0) gain += d; else loss -= d;
  }
  gain /= period; loss /= period;
  out[period] = loss === 0 ? 100 : 100 - 100 / (1 + gain / loss);
  for (let i = period + 1; i < c.length; i++) {
    const d = c[i].c - c[i - 1].c;
    gain = (gain * (period - 1) + Math.max(d, 0)) / period;
    loss = (loss * (period - 1) + Math.max(-d, 0)) / period;
    out[i] = loss === 0 ? 100 : 100 - 100 / (1 + gain / loss);
  }
  return out;
}
function macdSeries(c: Candle[]) {
  const closes = c.map((x) => x.c);
  const fast = emaSeries(closes, 12), slow = emaSeries(closes, 26);
  const line: (number | null)[] = c.map((_, i) =>
    fast[i] != null && slow[i] != null ? fast[i]! - slow[i]! : null);
  const firstIdx = line.findIndex((v) => v != null);
  const signal: (number | null)[] = new Array(c.length).fill(null);
  const hist: (number | null)[] = new Array(c.length).fill(null);
  if (firstIdx >= 0) {
    const sig = emaSeries(line.slice(firstIdx).map((v) => v ?? 0), 9);
    sig.forEach((v, j) => { signal[firstIdx + j] = v; });
    for (let i = 0; i < c.length; i++)
      if (line[i] != null && signal[i] != null) hist[i] = line[i]! - signal[i]!;
  }
  return { line, signal, hist };
}
interface Zone { i0: number; i1: number; top: number; bot: number; up: boolean; label: string; filled: boolean }
function gapZones(c: Candle[]): Zone[] {
  // threshold scales with the stock's typical range so volatile names
  // don't flag nearly every open as a gap
  const recent = c.slice(-200);
  const avgRangePct = recent.length
    ? recent.reduce((a, x) => a + ((x.h - x.l) / x.c) * 100, 0) / recent.length : 1;
  const threshold = Math.max(0.4, avgRangePct * 0.4);
  const out: Zone[] = [];
  for (let i = 1; i < c.length; i++) {
    const prev = c[i - 1].c, open = c[i].o;
    const pct = ((open - prev) / prev) * 100;
    if (Math.abs(pct) < threshold) continue;
    const up = open > prev;
    let fill = c.length - 1, filled = false;
    for (let j = i; j < c.length; j++) {
      if (up ? c[j].l <= prev : c[j].h >= prev) { fill = j; filled = true; break; }
    }
    out.push({ i0: i, i1: fill, top: Math.max(prev, open), bot: Math.min(prev, open), up, filled,
      label: `gap ${pct > 0 ? "+" : ""}${pct.toFixed(1)}%` });
  }
  const open = out.filter((z) => !z.filled).slice(-40);
  const done = out.filter((z) => z.filled).slice(-20);
  return [...done, ...open].sort((a, b) => a.i0 - b.i0);
}
function fvgZones(c: Candle[]): Zone[] {
  // average range as size yardstick
  const ranges = c.slice(-200).map((x) => x.h - x.l);
  const avgRange = ranges.length ? ranges.reduce((a, b) => a + b, 0) / ranges.length : 0;
  const out: Zone[] = [];
  for (let i = 2; i < c.length; i++) {
    const a = c[i - 2], b = c[i];
    let top = 0, bot = 0, up = false;
    if (a.h < b.l) { bot = a.h; top = b.l; up = true; }
    else if (a.l > b.h) { bot = b.h; top = a.l; up = false; }
    else continue;
    if (top - bot < avgRange * 0.25) continue; // ignore tiny imbalances
    let end = c.length - 1, filled = false;
    for (let j = i + 1; j < c.length; j++) {
      if (up ? c[j].l <= bot : c[j].h >= top) { end = j; filled = true; break; }
    }
    out.push({ i0: i - 1, i1: end, top, bot, up, filled, label: "FVG" });
  }
  // keep unmitigated + most recent mitigated, cap for readability
  const open = out.filter((z) => !z.filled);
  const done = out.filter((z) => z.filled).slice(-15);
  return [...done, ...open].sort((x, y) => x.i0 - y.i0).slice(-50);
}
function srLevels(c: Candle[]): { price: number; touches: number }[] {
  const pivots: number[] = [];
  const k = 5;
  for (let i = k; i < c.length - k; i++) {
    let hi = true, lo = true;
    for (let j = i - k; j <= i + k; j++) {
      if (c[j].h > c[i].h) hi = false;
      if (c[j].l < c[i].l) lo = false;
    }
    if (hi) pivots.push(c[i].h);
    if (lo) pivots.push(c[i].l);
  }
  const clusters: { price: number; touches: number }[] = [];
  for (const p of pivots) {
    const hit = clusters.find((cl) => Math.abs(cl.price - p) / p < 0.005);
    if (hit) { hit.price = (hit.price * hit.touches + p) / (hit.touches + 1); hit.touches++; }
    else clusters.push({ price: p, touches: 1 });
  }
  const last = c.length ? c[c.length - 1].c : 0;
  return clusters
    .filter((cl) => cl.touches >= 2)
    .sort((a, b) => Math.abs(a.price - last) - Math.abs(b.price - last))
    .slice(0, 8);
}

/**
 * Interactive candlestick chart (canvas) with toggleable swing-trading
 * indicators (gaps, FVG, MAs/EMA, Bollinger, VWAP, RSI, MACD, auto S/R,
 * volume) and drawing tools (trendline, ray, horizontal line, zone,
 * Fibonacci, measure), persisted per ticker.
 * Drag to pan · drag axes to stretch · pinch/Ctrl+scroll zoom.
 */
export interface ChartAlert { id: number; direction: "above" | "below"; price: number; triggeredAt: number | null }

interface AlertDrag {
  id: number; origPrice: number; price: number;
  phase: "drag" | "pending"; moved: boolean; startY: number;
}

export default function Chart({
  candles, avgCost, showCost, initialCount, height = 380, resetKey, ticker,
  alerts = [], onCreateAlert, onDeleteAlert, onMoveAlert,
}: {
  candles: Candle[]; avgCost: number | null; showCost: boolean;
  initialCount: number; height?: number; resetKey: string; ticker: string;
  alerts?: ChartAlert[];
  onCreateAlert?: (price: number) => void;
  onDeleteAlert?: (id: number) => void;
  onMoveAlert?: (id: number, price: number) => Promise<void>;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const cursorRef = useRef<{ x: number; y: number } | null>(null);
  const viewRef = useRef<View>({ start: 0, count: 60, priceScale: 1, priceShift: 0 });
  const drawRef = useRef<() => void>(() => {});
  const [ind, setInd] = useState<Indicators>(DEFAULT_IND);
  const [menuOpen, setMenuOpen] = useState(false);
  const [tool, setTool] = useState<Tool>("cursor");
  const [drawings, setDrawings] = useState<Drawing[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [pending, setPending] = useState<Drawing | null>(null);
  // drag-and-drop editing of an alert line; "pending" = dropped, awaiting ✓/✕
  const [alertDrag, setAlertDrag] = useState<AlertDrag | null>(null);
  const alertDragRef = useRef<AlertDrag | null>(null);
  const [alertSaving, setAlertSaving] = useState(false);
  const stateRef = useRef({ ind, tool, drawings, selectedId, pending, alerts, alertDrag });
  stateRef.current = { ind, tool, drawings, selectedId, pending, alerts, alertDrag };
  // edge alert button: follows cursor price on the price axis
  const [edgeBtn, setEdgeBtn] = useState<{ y: number; price: number } | null>(null);
  const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const undoRef = useRef<Drawing[][]>([]);

  const panels = (ind.rsi ? 1 : 0) + (ind.macd ? 1 : 0);
  const canvasH = height + panels * 88;

  /* persisted preferences + per-ticker drawings */
  useEffect(() => {
    try {
      const raw = localStorage.getItem("chart-indicators-v1");
      if (raw) setInd({ ...DEFAULT_IND, ...JSON.parse(raw) });
    } catch { /* ignore */ }
  }, []);
  useEffect(() => {
    try { localStorage.setItem("chart-indicators-v1", JSON.stringify(ind)); } catch { /* ignore */ }
  }, [ind]);
  useEffect(() => {
    setSelectedId(null); setPending(null); setAlertDrag(null); alertDragRef.current = null; undoRef.current = [];
    try {
      const raw = localStorage.getItem(`chart-drawings-${ticker}`);
      setDrawings(raw ? JSON.parse(raw) : []);
    } catch { setDrawings([]); }
  }, [ticker]);
  const saveDrawings = (next: Drawing[], pushUndo = true) => {
    if (pushUndo) undoRef.current.push(stateRef.current.drawings);
    setDrawings(next);
    try { localStorage.setItem(`chart-drawings-${ticker}`, JSON.stringify(next)); } catch { /* ignore */ }
  };

  useEffect(() => {
    setAlertDrag(null); alertDragRef.current = null; // timeframe/zoom switch discards an unconfirmed move
    const count = Math.min(initialCount, Math.max(candles.length, 1));
    viewRef.current = { start: Math.max(0, candles.length - count), count, priceScale: 1, priceShift: 0 };
    drawRef.current();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resetKey, candles.length]);

  const discardAlertMove = () => {
    alertDragRef.current = null;
    stateRef.current.alertDrag = null;
    setAlertDrag(null);
    drawRef.current();
  };
  const acceptAlertMove = async () => {
    const ad = alertDragRef.current;
    if (!ad || ad.phase !== "pending" || !onMoveAlert || alertSaving) return;
    setAlertSaving(true);
    try {
      await onMoveAlert(ad.id, ad.price);
      discardAlertMove();
    } catch {
      // Dashboard surfaces the error; keep the pending line for retry/discard
    } finally {
      setAlertSaving(false);
    }
  };
  const acceptRef = useRef(acceptAlertMove);
  acceptRef.current = acceptAlertMove;
  const discardRef = useRef(discardAlertMove);
  discardRef.current = discardAlertMove;

  const calc = useMemo(() => ({
    ma20: sma(candles, 20), ma50: sma(candles, 50), ma200: sma(candles, 200),
    ema20: emaSeries(candles.map((c) => c.c), 20),
    bb: bollinger(candles), rsi: rsiSeries(candles), macd: macdSeries(candles),
    gaps: gapZones(candles), fvg: fvgZones(candles), sr: srLevels(candles),
  }), [candles]);

  useEffect(() => {
    const canvas = canvasRef.current!;
    const ctx = canvas.getContext("2d")!;
    const AXIS_R = 64, AXIS_B = 24;
    const step = candles.length > 1
      ? Math.max(1, (candles[candles.length - 1].t - candles[0].t) / (candles.length - 1)) : 86400;

    const idxOfTime = (t: number) => {
      if (!candles.length) return 0;
      if (t <= candles[0].t) return (t - candles[0].t) / step;
      const last = candles[candles.length - 1];
      if (t >= last.t) return candles.length - 1 + (t - last.t) / step;
      let loI = 0, hiI = candles.length - 1;
      while (hiI - loI > 1) {
        const mid = (loI + hiI) >> 1;
        if (candles[mid].t <= t) loI = mid; else hiI = mid;
      }
      const span = candles[hiI].t - candles[loI].t || step;
      return loI + (t - candles[loI].t) / span;
    };

    function draw() {
      const { ind: I, drawings: draws, selectedId: selId, pending: pend } = stateRef.current;
      const dpr = window.devicePixelRatio || 1;
      const w = canvas.clientWidth, h = canvas.clientHeight;
      if (canvas.width !== Math.round(w * dpr)) { canvas.width = w * dpr; canvas.height = h * dpr; }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);
      const plotW = w - AXIS_R, plotH = h - AXIS_B;
      const panelH = 88;
      const nPanels = (I.rsi ? 1 : 0) + (I.macd ? 1 : 0);
      const mainH = plotH - nPanels * panelH;
      const volH = I.volume ? mainH * 0.14 : 0, priceH = mainH - volH;
      const view = viewRef.current;
      const start = Math.max(0, Math.floor(view.start));
      const end = Math.min(candles.length, Math.ceil(view.start + view.count));
      const vis = candles.slice(start, end);
      if (!vis.length) {
        ctx.fillStyle = "#8b949e"; ctx.font = "13px system-ui";
        ctx.fillText("No chart data", 16, 24);
        return;
      }
      let lo = Math.min(...vis.map((c) => c.l)), hi = Math.max(...vis.map((c) => c.h));
      if (showCost && avgCost) { lo = Math.min(lo, avgCost); hi = Math.max(hi, avgCost); }
      const mid = (lo + hi) / 2, span = Math.max((hi - lo) * 1.08, hi * 0.01) / view.priceScale;
      lo = mid - span / 2 + view.priceShift; hi = mid + span / 2 + view.priceShift;
      const x = (i: number) => ((i - view.start + 0.5) / view.count) * plotW;
      const bw = Math.max(1, (plotW / view.count) * 0.65);
      const y = (p: number) => priceH - ((p - lo) / (hi - lo)) * priceH;
      const maxVol = Math.max(...vis.map((c) => c.v), 1);
      const fp = (p: number) => p.toFixed(p >= 1 ? 2 : p >= 0.1 ? 3 : 4);
      const clipMain = () => { ctx.beginPath(); ctx.rect(0, 0, plotW, mainH); ctx.clip(); };

      ctx.save(); clipMain();
      // extended-hours shading
      ctx.fillStyle = "rgba(88,101,242,0.10)";
      vis.forEach((c, i) => { if (c.ext) ctx.fillRect(x(start + i) - plotW / view.count / 2, 0, plotW / view.count, mainH); });

      // gap / FVG zones (behind candles)
      const drawZones = (zones: Zone[], kind: "gap" | "fvg") => {
        for (const z of zones) {
          if (z.i1 < start || z.i0 >= end) continue;
          const x0 = x(z.i0) - plotW / view.count / 2;
          const x1 = z.filled ? x(z.i1) : plotW;
          const yT = y(z.top), yB = y(z.bot);
          if (yB < 0 || yT > priceH) continue;
          const base = z.up ? "46,160,67" : "248,81,73";
          ctx.fillStyle = `rgba(${base},${z.filled ? 0.05 : kind === "fvg" ? 0.13 : 0.16})`;
          ctx.fillRect(Math.max(x0, 0), yT, Math.min(x1, plotW) - Math.max(x0, 0), Math.max(1, yB - yT));
          ctx.strokeStyle = `rgba(${base},${z.filled ? 0.18 : 0.45})`;
          ctx.setLineDash(kind === "fvg" ? [3, 3] : []);
          ctx.beginPath(); ctx.moveTo(Math.max(x0, 0), yT); ctx.lineTo(Math.min(x1, plotW), yT);
          ctx.moveTo(Math.max(x0, 0), yB); ctx.lineTo(Math.min(x1, plotW), yB); ctx.stroke();
          ctx.setLineDash([]);
          if (!z.filled && x0 > -40 && x0 < plotW - 44 && yB - yT > 11) {
            ctx.font = "10px system-ui"; ctx.fillStyle = `rgba(${base},0.95)`; ctx.textBaseline = "middle";
            ctx.fillText(z.label, Math.max(x0, 0) + 3, (yT + yB) / 2);
          }
        }
      };
      if (I.gaps) drawZones(calc.gaps, "gap");
      if (I.fvg) drawZones(calc.fvg, "fvg");

      // grid + price axis
      ctx.font = "11px system-ui"; ctx.textBaseline = "middle";
      for (let g = 0; g <= 5; g++) {
        const p = lo + ((hi - lo) * g) / 5, yy = y(p);
        ctx.strokeStyle = "rgba(139,148,158,0.15)";
        ctx.beginPath(); ctx.moveTo(0, yy); ctx.lineTo(plotW, yy); ctx.stroke();
      }
      ctx.restore();
      ctx.font = "11px system-ui"; ctx.textBaseline = "middle"; ctx.fillStyle = "#8b949e";
      for (let g = 0; g <= 5; g++) {
        const p = lo + ((hi - lo) * g) / 5;
        ctx.fillText(fp(p), plotW + 6, y(p));
      }
      // time axis
      const labelEvery = Math.max(1, Math.floor(vis.length / 6));
      vis.forEach((c, i) => {
        if (i % labelEvery !== 0) return;
        const d = new Date(c.t * 1000);
        const label = view.count > 200
          ? d.toLocaleDateString(undefined, { month: "short", year: "2-digit" })
          : d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
        ctx.fillText(label, Math.min(x(start + i) - 18, plotW - 44), plotH + 12);
      });

      ctx.save(); clipMain();
      // volume + candles
      vis.forEach((c, i) => {
        const up = c.c >= c.o, col = up ? "#2ea043" : "#f85149";
        if (I.volume) {
          ctx.fillStyle = up ? "rgba(46,160,67,0.45)" : "rgba(248,81,73,0.45)";
          const vh = (c.v / maxVol) * volH;
          ctx.fillRect(x(start + i) - bw / 2, mainH - vh, bw, vh);
        }
        ctx.strokeStyle = col; ctx.fillStyle = col;
        ctx.beginPath(); ctx.moveTo(x(start + i), y(c.h)); ctx.lineTo(x(start + i), y(c.l)); ctx.stroke();
        const top = y(Math.max(c.o, c.c)), bot = y(Math.min(c.o, c.c));
        ctx.fillRect(x(start + i) - bw / 2, top, bw, Math.max(1, bot - top));
      });

      // line overlays
      const line = (series: (number | null)[], color: string, width = 1.2, dash: number[] = []) => {
        ctx.strokeStyle = color; ctx.lineWidth = width; ctx.setLineDash(dash);
        ctx.beginPath();
        let started = false;
        for (let i = Math.max(0, start - 1); i < end; i++) {
          const v = series[i];
          if (v == null) { started = false; continue; }
          const px = x(i), py = y(v);
          if (!started) { ctx.moveTo(px, py); started = true; } else ctx.lineTo(px, py);
        }
        ctx.stroke(); ctx.setLineDash([]); ctx.lineWidth = 1;
      };
      if (I.bb) {
        // translucent band fill
        ctx.fillStyle = "rgba(88,166,255,0.07)";
        ctx.beginPath();
        let started = false;
        for (let i = start; i < end; i++) {
          if (calc.bb.up[i] == null) continue;
          const px = x(i), py = y(calc.bb.up[i]!);
          if (!started) { ctx.moveTo(px, py); started = true; } else ctx.lineTo(px, py);
        }
        for (let i = end - 1; i >= start; i--) {
          if (calc.bb.dn[i] == null) continue;
          ctx.lineTo(x(i), y(calc.bb.dn[i]!));
        }
        ctx.closePath(); ctx.fill();
        line(calc.bb.up, "rgba(88,166,255,0.55)", 1);
        line(calc.bb.dn, "rgba(88,166,255,0.55)", 1);
        line(calc.bb.mid, "rgba(88,166,255,0.35)", 1, [4, 4]);
      }
      if (I.ma20) line(calc.ma20, "#d29922");
      if (I.ma50) line(calc.ma50, "#58a6ff");
      if (I.ma200) line(calc.ma200, "#f85149", 1.4);
      if (I.ema20) line(calc.ema20, "#3fb950");
      if (I.vwap) {
        // anchored to first visible candle
        const series: (number | null)[] = new Array(candles.length).fill(null);
        let pv = 0, vv = 0;
        for (let i = start; i < end; i++) {
          const c = candles[i];
          pv += ((c.h + c.l + c.c) / 3) * c.v; vv += c.v;
          series[i] = vv > 0 ? pv / vv : null;
        }
        line(series, "#e3b341", 1.4, [7, 4]);
      }
      if (I.sr) {
        ctx.font = "10px system-ui";
        for (const lvl of calc.sr) {
          const yy = y(lvl.price);
          if (yy < 0 || yy > priceH) continue;
          ctx.strokeStyle = "rgba(210,153,34,0.5)"; ctx.setLineDash([8, 5]);
          ctx.beginPath(); ctx.moveTo(0, yy); ctx.lineTo(plotW, yy); ctx.stroke();
          ctx.setLineDash([]);
          ctx.fillStyle = "rgba(210,153,34,0.95)";
          ctx.fillText(`${fp(lvl.price)} ×${lvl.touches}`, 6, yy - 7);
        }
      }

      // average-cost line
      if (showCost && avgCost) {
        ctx.strokeStyle = "#bc8cff"; ctx.setLineDash([6, 4]);
        ctx.beginPath(); ctx.moveTo(0, y(avgCost)); ctx.lineTo(plotW, y(avgCost)); ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = "#bc8cff"; ctx.font = "11px system-ui";
        ctx.fillText(`avg cost ${avgCost.toFixed(2)}`, 8, y(avgCost) - 8);
      }
      // last price line
      const last = candles[candles.length - 1];
      if (last) {
        const upDay = candles.length > 1 ? last.c >= candles[candles.length - 2].c : true;
        ctx.strokeStyle = upDay ? "rgba(63,185,80,0.55)" : "rgba(248,81,73,0.55)";
        ctx.setLineDash([3, 3]);
        ctx.beginPath(); ctx.moveTo(0, y(last.c)); ctx.lineTo(plotW, y(last.c)); ctx.stroke();
        ctx.setLineDash([]);
      }

      /* ---- price alerts for this ticker (drag a line to move it) ---- */
      const ad = stateRef.current.alertDrag;
      for (const a of stateRef.current.alerts) {
        const dragging = ad && ad.id === a.id && ad.moved;
        if (dragging) {
          // ghost of the original price while dragging / awaiting ✓-✕
          const gy = y(ad.origPrice);
          if (gy >= 0 && gy <= priceH) {
            ctx.strokeStyle = "rgba(139,148,158,0.45)"; ctx.setLineDash([2, 5]); ctx.lineWidth = 1;
            ctx.beginPath(); ctx.moveTo(0, gy); ctx.lineTo(plotW, gy); ctx.stroke();
            ctx.setLineDash([]);
            ctx.font = "10.5px system-ui"; ctx.textBaseline = "middle";
            const wasLabel = `was ${fp(ad.origPrice)}`;
            ctx.fillStyle = "rgba(13,17,23,0.75)";
            ctx.fillRect(4, gy - 15, ctx.measureText(wasLabel).width + 6, 13);
            ctx.fillStyle = "rgba(139,148,158,0.9)";
            ctx.fillText(wasLabel, 7, gy - 8);
          }
          const yy = y(ad.price);
          if (yy < 0 || yy > priceH) continue;
          ctx.strokeStyle = "#f0b72f"; ctx.lineWidth = 2.2;
          ctx.beginPath(); ctx.moveTo(0, yy); ctx.lineTo(plotW, yy); ctx.stroke();
          ctx.lineWidth = 1;
          ctx.font = "600 11px system-ui"; ctx.fillStyle = "#f0b72f"; ctx.textBaseline = "middle";
          ctx.fillText(fp(ad.price), 6, yy - 9);
          continue;
        }
        const yy = y(a.price);
        if (yy < 0 || yy > priceH) continue;
        const col = a.triggeredAt ? "rgba(139,148,158,0.6)" : "rgba(240,183,47,0.85)";
        ctx.strokeStyle = col; ctx.setLineDash([6, 4]); ctx.lineWidth = 1.2;
        ctx.beginPath(); ctx.moveTo(0, yy); ctx.lineTo(plotW, yy); ctx.stroke();
        ctx.setLineDash([]); ctx.lineWidth = 1;
        ctx.font = "10.5px system-ui"; ctx.fillStyle = col; ctx.textBaseline = "middle";
        ctx.fillText(`${a.direction === "above" ? "▲" : "▼"} ${fp(a.price)}`, 6, yy - 8);
      }

      /* ---- drawings ---- */
      const proj = (pt: Pt) => ({ px: x(idxOfTime(pt.t)), py: y(pt.p) });
      const drawOne = (d: Drawing, isSel: boolean, isPend: boolean) => {
        const A = proj(d.a), B = proj(d.b);
        const col = isSel ? "#f0b72f" : isPend ? "#a5d6ff" : "#58a6ff";
        ctx.strokeStyle = col; ctx.lineWidth = isSel ? 2 : 1.5;
        ctx.font = "10.5px system-ui";
        if (d.type === "trend" || d.type === "ray") {
          let ex = B.px, ey = B.py;
          if (d.type === "ray" && B.px !== A.px) {
            const slope = (B.py - A.py) / (B.px - A.px);
            ex = B.px > A.px ? plotW : 0;
            ey = A.py + slope * (ex - A.px);
          }
          ctx.beginPath(); ctx.moveTo(A.px, A.py); ctx.lineTo(ex, ey); ctx.stroke();
        } else if (d.type === "hline") {
          ctx.beginPath(); ctx.moveTo(0, A.py); ctx.lineTo(plotW, A.py); ctx.stroke();
          ctx.fillStyle = col;
          ctx.fillText(fp(d.a.p), 6, A.py - 8);
        } else if (d.type === "rect") {
          const rx = Math.min(A.px, B.px), ry = Math.min(A.py, B.py);
          const rw = Math.abs(B.px - A.px), rh = Math.abs(B.py - A.py);
          ctx.fillStyle = isSel ? "rgba(240,183,47,0.14)" : "rgba(88,166,255,0.12)";
          ctx.fillRect(rx, ry, rw, rh);
          ctx.strokeRect(rx, ry, rw, rh);
          ctx.fillStyle = col;
          ctx.fillText(`${fp(Math.max(d.a.p, d.b.p))} – ${fp(Math.min(d.a.p, d.b.p))}`, rx + 4, ry + 10);
        } else if (d.type === "fib") {
          const x0 = Math.min(A.px, B.px), x1 = Math.max(B.px, A.px + 60);
          for (const lvl of FIB_LEVELS) {
            const p = d.a.p + (d.b.p - d.a.p) * lvl;
            const yy = y(p);
            ctx.strokeStyle = lvl === 0.5 || lvl === 0.618 ? "rgba(240,183,47,0.85)" : "rgba(88,166,255,0.55)";
            ctx.beginPath(); ctx.moveTo(x0, yy); ctx.lineTo(Math.min(x1, plotW), yy); ctx.stroke();
            ctx.fillStyle = "#c9d1d9";
            ctx.fillText(`${(lvl * 100).toFixed(1)}% ${fp(p)}`, Math.min(x0 + 4, plotW - 92), yy - 6);
          }
          ctx.strokeStyle = col; ctx.setLineDash([3, 3]);
          ctx.beginPath(); ctx.moveTo(A.px, A.py); ctx.lineTo(B.px, B.py); ctx.stroke();
          ctx.setLineDash([]);
        } else if (d.type === "measure") {
          const pct = d.a.p ? ((d.b.p - d.a.p) / d.a.p) * 100 : 0;
          const bars = Math.round(Math.abs(idxOfTime(d.b.t) - idxOfTime(d.a.t)));
          const upM = pct >= 0;
          ctx.fillStyle = upM ? "rgba(46,160,67,0.13)" : "rgba(248,81,73,0.13)";
          ctx.fillRect(Math.min(A.px, B.px), Math.min(A.py, B.py), Math.abs(B.px - A.px), Math.abs(B.py - A.py));
          ctx.strokeStyle = upM ? "#3fb950" : "#f85149";
          ctx.strokeRect(Math.min(A.px, B.px), Math.min(A.py, B.py), Math.abs(B.px - A.px), Math.abs(B.py - A.py));
          ctx.beginPath(); ctx.moveTo(A.px, A.py); ctx.lineTo(B.px, B.py); ctx.stroke();
          ctx.font = "600 11.5px system-ui"; ctx.fillStyle = upM ? "#3fb950" : "#f85149";
          ctx.fillText(`${pct >= 0 ? "+" : ""}${pct.toFixed(2)}% · ${bars} bars`, Math.min(A.px, B.px) + 4, Math.min(A.py, B.py) - 8);
        }
        if (isSel || isPend) {
          ctx.fillStyle = "#0d1117"; ctx.strokeStyle = col; ctx.lineWidth = 1.5;
          for (const P of d.type === "hline" ? [A] : [A, B]) {
            ctx.beginPath(); ctx.arc(P.px, P.py, 4, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
          }
        }
        ctx.lineWidth = 1;
      };
      for (const d of draws) drawOne(d, d.id === selId, false);
      if (pend) drawOne(pend, false, true);
      ctx.restore();

      // last-price tag on axis
      if (last) {
        const yy = Math.min(Math.max(y(last.c), 9), priceH - 9);
        const upDay = candles.length > 1 ? last.c >= candles[candles.length - 2].c : true;
        ctx.fillStyle = upDay ? "#238636" : "#da3633";
        ctx.beginPath(); ctx.roundRect(plotW + 2, yy - 9, AXIS_R - 4, 18, 3); ctx.fill();
        ctx.fillStyle = "#fff"; ctx.font = "600 11px system-ui"; ctx.textBaseline = "middle";
        ctx.fillText(fp(last.c), plotW + 6, yy);
      }

      // alert labels on the price axis (drag to move, click to delete)
      for (const a of stateRef.current.alerts) {
        const ad2 = stateRef.current.alertDrag;
        const dragging = ad2 && ad2.id === a.id && ad2.moved;
        const price = dragging ? ad2.price : a.price;
        const yy = y(price);
        if (yy < 0 || yy > priceH) continue;
        ctx.fillStyle = dragging ? "#d29922" : a.triggeredAt ? "#30363d" : "#9e6a03";
        ctx.beginPath(); ctx.roundRect(plotW + 2, yy - 9, AXIS_R - 4, 18, 3); ctx.fill();
        if (dragging) { ctx.strokeStyle = "#f0b72f"; ctx.stroke(); }
        ctx.fillStyle = "#fff"; ctx.font = "600 11px system-ui"; ctx.textBaseline = "middle";
        ctx.fillText(`${a.direction === "above" ? "▲" : "▼"} ${fp(price)}`, plotW + 6, yy);
      }

      /* ---- sub-panels ---- */
      let panelTop = mainH;
      const cur = cursorRef.current;
      const curIdx = cur && cur.x >= 0 && cur.x <= plotW
        ? Math.min(candles.length - 1, Math.max(0, Math.floor(view.start + (cur.x / plotW) * view.count)))
        : null;
      const drawPanel = (label: string, render: (top: number, ph: number) => void) => {
        ctx.strokeStyle = "rgba(139,148,158,0.25)";
        ctx.beginPath(); ctx.moveTo(0, panelTop); ctx.lineTo(plotW, panelTop); ctx.stroke();
        ctx.save();
        ctx.beginPath(); ctx.rect(0, panelTop, plotW, panelH); ctx.clip();
        render(panelTop, panelH);
        ctx.restore();
        ctx.font = "10.5px system-ui"; ctx.fillStyle = "#8b949e"; ctx.textBaseline = "top";
        ctx.fillText(label, 6, panelTop + 4);
        panelTop += panelH;
      };
      if (I.rsi) drawPanel(`RSI 14${curIdx != null && calc.rsi[curIdx] != null ? ` · ${calc.rsi[curIdx]!.toFixed(1)}` : ""}`, (top, ph) => {
        const ry = (v: number) => top + ph - (v / 100) * ph;
        ctx.fillStyle = "rgba(248,81,73,0.06)"; ctx.fillRect(0, ry(100), plotW, ry(70) - ry(100));
        ctx.fillStyle = "rgba(46,160,67,0.06)"; ctx.fillRect(0, ry(30), plotW, ry(0) - ry(30));
        ctx.strokeStyle = "rgba(139,148,158,0.35)"; ctx.setLineDash([4, 4]);
        for (const v of [30, 50, 70]) { ctx.beginPath(); ctx.moveTo(0, ry(v)); ctx.lineTo(plotW, ry(v)); ctx.stroke(); }
        ctx.setLineDash([]);
        ctx.fillStyle = "#8b949e"; ctx.font = "10px system-ui"; ctx.textBaseline = "middle";
        ctx.fillText("70", plotW + 6, ry(70)); ctx.fillText("30", plotW + 6, ry(30));
        ctx.strokeStyle = "#bc8cff"; ctx.lineWidth = 1.4; ctx.beginPath();
        let started = false;
        for (let i = Math.max(0, start - 1); i < end; i++) {
          const v = calc.rsi[i]; if (v == null) { started = false; continue; }
          const px = x(i), py = ry(v);
          if (!started) { ctx.moveTo(px, py); started = true; } else ctx.lineTo(px, py);
        }
        ctx.stroke(); ctx.lineWidth = 1;
      });
      if (I.macd) drawPanel(`MACD 12,26,9${curIdx != null && calc.macd.line[curIdx] != null ? ` · ${calc.macd.line[curIdx]!.toFixed(3)}` : ""}`, (top, ph) => {
        let mx = 0;
        for (let i = start; i < end; i++) {
          for (const s of [calc.macd.line, calc.macd.signal, calc.macd.hist]) {
            const v = s[i]; if (v != null) mx = Math.max(mx, Math.abs(v));
          }
        }
        if (!mx) return;
        const my = (v: number) => top + ph / 2 - (v / mx) * (ph / 2 - 6);
        ctx.strokeStyle = "rgba(139,148,158,0.35)";
        ctx.beginPath(); ctx.moveTo(0, my(0)); ctx.lineTo(plotW, my(0)); ctx.stroke();
        for (let i = start; i < end; i++) {
          const v = calc.macd.hist[i]; if (v == null) continue;
          ctx.fillStyle = v >= 0 ? "rgba(46,160,67,0.55)" : "rgba(248,81,73,0.55)";
          ctx.fillRect(x(i) - bw / 2, Math.min(my(0), my(v)), bw, Math.max(1, Math.abs(my(v) - my(0))));
        }
        const mline = (series: (number | null)[], color: string) => {
          ctx.strokeStyle = color; ctx.lineWidth = 1.3; ctx.beginPath();
          let started = false;
          for (let i = Math.max(0, start - 1); i < end; i++) {
            const v = series[i]; if (v == null) { started = false; continue; }
            const px = x(i), py = my(v);
            if (!started) { ctx.moveTo(px, py); started = true; } else ctx.lineTo(px, py);
          }
          ctx.stroke(); ctx.lineWidth = 1;
        };
        mline(calc.macd.line, "#58a6ff");
        mline(calc.macd.signal, "#f0883e");
      });

      // cursor crosshair + readout (date/time + OHLC, small, top-left)
      if (cur && cur.x >= 0 && cur.x <= plotW && cur.y >= 0 && cur.y <= plotH && curIdx != null) {
        const idx = curIdx;
        const c = candles[idx];
        if (c) {
          const cx = x(idx);
          const cy = Math.min(cur.y, priceH);
          ctx.strokeStyle = "rgba(139,148,158,0.45)"; ctx.setLineDash([4, 4]);
          ctx.beginPath(); ctx.moveTo(cx, 0); ctx.lineTo(cx, plotH); ctx.stroke();
          if (cur.y <= mainH) { ctx.beginPath(); ctx.moveTo(0, cy); ctx.lineTo(plotW, cy); ctx.stroke(); }
          ctx.setLineDash([]);
          // cursor price tag is a DOM element on the axis (price + tiny
          // bell alert icon in one div) — see .cursor-price-tag below
          const d = new Date(c.t * 1000);
          const dateLabel = d.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" })
            + (step < 86400 ? " " + d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", hour12: false }) : "")
            + (c.ext ? " · ext" : "");
          const up = c.c >= c.o;
          const segments: [string, string, boolean][] = plotW < 520
            ? [[dateLabel + "  ", "#8b949e", false], ["C " + fp(c.c), up ? "#3fb950" : "#f85149", true]]
            : [
                [dateLabel + "  ", "#8b949e", false],
                [`O ${fp(c.o)}  H ${fp(c.h)}  L ${fp(c.l)}  `, "#c9d1d9", false],
                ["C " + fp(c.c), up ? "#3fb950" : "#f85149", true],
              ];
          const font = (bold: boolean) => `${bold ? "600 " : ""}11.5px system-ui`;
          let textW = 0;
          for (const [text, , bold] of segments) { ctx.font = font(bold); textW += ctx.measureText(text).width; }
          const padX = 8, boxH = 22, boxX = 8, boxY = 8;
          ctx.fillStyle = "rgba(13,17,23,0.78)";
          ctx.strokeStyle = "rgba(48,54,61,0.9)";
          ctx.beginPath();
          ctx.roundRect(boxX, boxY, textW + padX * 2, boxH, 6);
          ctx.fill(); ctx.stroke();
          let tx = boxX + padX;
          ctx.textBaseline = "middle";
          for (const [text, color, bold] of segments) {
            ctx.font = font(bold); ctx.fillStyle = color;
            ctx.fillText(text, tx, boxY + boxH / 2 + 0.5);
            tx += ctx.measureText(text).width;
          }
        }
      }
    }
    drawRef.current = draw;
    draw();
    const ro = new ResizeObserver(draw);
    ro.observe(canvas);

    /* ---- geometry helpers for interaction ---- */
    const geom = () => {
      const plotW = canvas.clientWidth - AXIS_R;
      const nPanels = (stateRef.current.ind.rsi ? 1 : 0) + (stateRef.current.ind.macd ? 1 : 0);
      const mainH = canvas.clientHeight - AXIS_B - nPanels * 88;
      const volH = stateRef.current.ind.volume ? mainH * 0.14 : 0;
      return { plotW, mainH, priceH: mainH - volH };
    };
    const priceRange = () => {
      const view = viewRef.current;
      const s = Math.max(0, Math.floor(view.start));
      const e = Math.min(candles.length, Math.ceil(view.start + view.count));
      const vis = candles.slice(s, e);
      let lo = Math.min(...vis.map((c) => c.l)), hi = Math.max(...vis.map((c) => c.h));
      if (showCost && avgCost) { lo = Math.min(lo, avgCost); hi = Math.max(hi, avgCost); }
      const mid = (lo + hi) / 2, sp = Math.max((hi - lo) * 1.08, hi * 0.01) / view.priceScale;
      return { lo: mid - sp / 2 + view.priceShift, hi: mid + sp / 2 + view.priceShift };
    };
    const toPt = (px: number, py: number, snap: boolean): Pt => {
      const { plotW, priceH } = geom();
      const view = viewRef.current;
      const { lo, hi } = priceRange();
      const idxF = view.start + (px / plotW) * view.count - 0.5;
      let price = lo + ((priceH - py) / priceH) * (hi - lo);
      let t: number;
      const idx = Math.round(idxF);
      if (snap && idx >= 0 && idx < candles.length) {
        const c = candles[idx];
        const cx = ((idx - view.start + 0.5) / view.count) * plotW;
        if (Math.abs(px - cx) < Math.max(10, plotW / view.count)) {
          // magnet to nearest OHLC within 10px vertically
          const yOf = (p: number) => priceH - ((p - lo) / (hi - lo)) * priceH;
          for (const cand of [c.o, c.h, c.l, c.c])
            if (Math.abs(py - yOf(cand)) < 10) price = cand;
          t = c.t;
          return { t, p: price };
        }
      }
      if (!candles.length) t = 0;
      else if (idxF <= 0) t = candles[0].t + idxF * step;
      else if (idxF >= candles.length - 1) t = candles[candles.length - 1].t + (idxF - (candles.length - 1)) * step;
      else {
        const i0 = Math.floor(idxF), frac = idxF - i0;
        t = candles[i0].t + frac * (candles[i0 + 1].t - candles[i0].t);
      }
      return { t: Math.round(t), p: price };
    };
    const projXY = (pt: Pt) => {
      const { plotW, priceH } = geom();
      const view = viewRef.current;
      const { lo, hi } = priceRange();
      return {
        px: ((idxOfTime(pt.t) - view.start + 0.5) / view.count) * plotW,
        py: priceH - ((pt.p - lo) / (hi - lo)) * priceH,
      };
    };
    const distSeg = (px: number, py: number, a: { px: number; py: number }, b: { px: number; py: number }) => {
      const dx = b.px - a.px, dy = b.py - a.py;
      const len2 = dx * dx + dy * dy || 1;
      const t = Math.min(1, Math.max(0, ((px - a.px) * dx + (py - a.py) * dy) / len2));
      return Math.hypot(px - (a.px + t * dx), py - (a.py + t * dy));
    };
    const hitDrawing = (px: number, py: number): Drawing | null => {
      const { plotW } = geom();
      const list = [...stateRef.current.drawings].reverse();
      for (const d of list) {
        const A = projXY(d.a), B = projXY(d.b);
        if (d.type === "hline") { if (Math.abs(py - A.py) < 6) return d; }
        else if (d.type === "trend" || d.type === "measure") { if (distSeg(px, py, A, B) < 6) return d; }
        else if (d.type === "ray") {
          const ex = B.px > A.px ? plotW : 0;
          const ey = B.px !== A.px ? A.py + ((B.py - A.py) / (B.px - A.px)) * (ex - A.px) : B.py;
          if (distSeg(px, py, A, { px: ex, py: ey }) < 6) return d;
        } else if (d.type === "rect") {
          const rx = Math.min(A.px, B.px), ry = Math.min(A.py, B.py);
          const rw = Math.abs(B.px - A.px), rh = Math.abs(B.py - A.py);
          const nearEdge =
            (Math.abs(px - rx) < 6 || Math.abs(px - (rx + rw)) < 6) && py >= ry - 6 && py <= ry + rh + 6 ||
            (Math.abs(py - ry) < 6 || Math.abs(py - (ry + rh)) < 6) && px >= rx - 6 && px <= rx + rw + 6;
          if (nearEdge) return d;
        } else if (d.type === "fib") {
          if (distSeg(px, py, A, B) < 6) return d;
          for (const lvl of FIB_LEVELS) {
            const p = d.a.p + (d.b.p - d.a.p) * lvl;
            const yy = projXY({ t: d.a.t, p }).py;
            if (Math.abs(py - yy) < 5 && px >= Math.min(A.px, B.px) - 6 && px <= Math.max(A.px, B.px) + 66) return d;
          }
        }
      }
      return null;
    };

    // ---- interaction ----
    const pointers = new Map<number, { x: number; y: number }>();
    let drag: { mode: "pan" | "y" | "x"; x: number; y: number; view: View } | null = null;
    let pinchDist = 0;
    let drawDrag: { startX: number; startY: number; moved: boolean } | null = null;
    let moveDrag: { id: string; startPt: Pt; orig: Drawing; moved: boolean } | null = null;
    let alertPointerId: number | null = null;
    const setAD = (v: AlertDrag | null) => {
      alertDragRef.current = v;
      stateRef.current.alertDrag = v;
      setAlertDrag(v);
      draw();
    };
    const priceAtY = (py: number) => {
      const { priceH } = geom();
      const { lo, hi } = priceRange();
      const raw = lo + ((priceH - py) / priceH) * (hi - lo);
      const rounded = Number(raw.toFixed(raw < 10 ? 3 : 2));
      return Math.max(rounded, raw < 10 ? 0.001 : 0.01);
    };

    const clamp = () => {
      const v = viewRef.current;
      v.count = Math.min(Math.max(v.count, 5), Math.max(candles.length, 5));
      v.start = Math.min(Math.max(v.start, -v.count * 0.2), Math.max(0, candles.length - v.count * 0.2));
      v.priceScale = Math.min(Math.max(v.priceScale, 0.2), 8);
    };
    const finishPending = (d: Drawing) => {
      saveDrawings([...stateRef.current.drawings, d]);
      setPending(null);
      setSelectedId(d.id);
    };
    const onDown = (e: PointerEvent) => {
      cursorRef.current = { x: e.offsetX, y: e.offsetY };
      canvas.setPointerCapture(e.pointerId);
      pointers.set(e.pointerId, { x: e.offsetX, y: e.offsetY });
      if (pointers.size === 2) {
        const [a, b] = [...pointers.values()];
        pinchDist = Math.hypot(a.x - b.x, a.y - b.y);
        drag = null; drawDrag = null; moveDrag = null;
        if (alertPointerId != null) {
          alertPointerId = null;
          if (alertDragRef.current?.phase === "drag") setAD(null);
        }
        return;
      }
      const { plotW, mainH } = geom();
      const inPlot = e.offsetX <= plotW && e.offsetY <= mainH;
      const { tool: activeTool, pending: pend } = stateRef.current;
      if (inPlot && activeTool !== "cursor") {
        const pt = toPt(e.offsetX, e.offsetY, true);
        if (activeTool === "hline") {
          finishPending({ id: Math.random().toString(36).slice(2), type: "hline", a: pt, b: pt });
          return;
        }
        if (pend) { // second click completes click-click placement
          finishPending({ ...pend, b: pt });
          return;
        }
        setPending({ id: Math.random().toString(36).slice(2), type: activeTool, a: pt, b: pt });
        drawDrag = { startX: e.offsetX, startY: e.offsetY, moved: false };
        draw();
        return;
      }
      if (activeTool === "cursor" && (onDeleteAlert || onMoveAlert)) {
        const { priceH, mainH } = geom();
        const { lo, hi } = priceRange();
        for (const a of stateRef.current.alerts) {
          const yy = priceH - ((a.price - lo) / (hi - lo)) * priceH;
          // grab the line itself or its price-axis label; a pending move on
          // another alert is discarded when a new grab starts
          if (Math.abs(e.offsetY - yy) < 8 && e.offsetY <= mainH) {
            alertPointerId = e.pointerId;
            canvas.style.cursor = "ns-resize";
            setAD({ id: a.id, origPrice: a.price, price: a.price, phase: "drag", moved: false, startY: e.offsetY });
            return;
          }
        }
      }
      if (inPlot && activeTool === "cursor") {
        const hit = hitDrawing(e.offsetX, e.offsetY);
        if (hit) {
          setSelectedId(hit.id);
          moveDrag = { id: hit.id, startPt: toPt(e.offsetX, e.offsetY, false), orig: hit, moved: false };
          draw();
          return;
        }
        setSelectedId(null);
      }
      const plotH = canvas.clientHeight - AXIS_B;
      const mode = e.offsetX > plotW ? "y" : e.offsetY > plotH ? "x" : "pan";
      drag = { mode, x: e.offsetX, y: e.offsetY, view: { ...viewRef.current } };
    };
    const onMove = (e: PointerEvent) => {
      cursorRef.current = { x: e.offsetX, y: e.offsetY };
      const { pending: pend } = stateRef.current;
      if (pend && !pointers.has(e.pointerId)) {
        setPending({ ...pend, b: toPt(e.offsetX, e.offsetY, true) });
        return;
      }
      if (!pointers.has(e.pointerId)) {
        // hover: ns-resize over a draggable alert line
        if (stateRef.current.tool === "cursor" && onMoveAlert) {
          const { priceH, mainH } = geom();
          const { lo, hi } = priceRange();
          const over = e.offsetY <= mainH && stateRef.current.alerts.some(
            (a) => Math.abs(e.offsetY - (priceH - ((a.price - lo) / (hi - lo)) * priceH)) < 8);
          canvas.style.cursor = over ? "ns-resize" : "grab";
        }
        draw(); return;
      } // hover readout
      pointers.set(e.pointerId, { x: e.offsetX, y: e.offsetY });
      if (alertPointerId === e.pointerId && alertDragRef.current?.phase === "drag") {
        const ad = alertDragRef.current;
        const moved = ad.moved || Math.abs(e.offsetY - ad.startY) > 4;
        setAD({ ...ad, moved, price: moved ? priceAtY(e.offsetY) : ad.origPrice });
        return;
      }
      const v = viewRef.current;
      if (pointers.size === 2 && pinchDist > 0) {
        const [a, b] = [...pointers.values()];
        const d = Math.hypot(a.x - b.x, a.y - b.y);
        v.count *= pinchDist / Math.max(d, 1);
        pinchDist = d; clamp(); draw();
        return;
      }
      if (drawDrag && stateRef.current.pending) {
        if (Math.hypot(e.offsetX - drawDrag.startX, e.offsetY - drawDrag.startY) > 4) drawDrag.moved = true;
        setPending({ ...stateRef.current.pending, b: toPt(e.offsetX, e.offsetY, true) });
        return;
      }
      if (moveDrag) {
        const pt = toPt(e.offsetX, e.offsetY, false);
        const dt = pt.t - moveDrag.startPt.t, dp = pt.p - moveDrag.startPt.p;
        if (Math.abs(dt) > 0 || Math.abs(dp) > 0) moveDrag.moved = true;
        const moved: Drawing = {
          ...moveDrag.orig,
          a: { t: moveDrag.orig.a.t + dt, p: moveDrag.orig.a.p + dp },
          b: { t: moveDrag.orig.b.t + dt, p: moveDrag.orig.b.p + dp },
        };
        setDrawings(stateRef.current.drawings.map((d) => (d.id === moveDrag!.id ? moved : d)));
        return;
      }
      if (!drag) return;
      const { plotW } = geom();
      const plotH = canvas.clientHeight - AXIS_B;
      const dx = e.offsetX - drag.x, dy = e.offsetY - drag.y;
      if (drag.mode === "pan") {
        v.start = drag.view.start - (dx / plotW) * drag.view.count;
        const spanApprox = Math.abs(drag.view.priceShift) + 1;
        v.priceShift = drag.view.priceShift + (dy / plotH) * spanApprox * 0.5;
      } else if (drag.mode === "y") {
        v.priceScale = drag.view.priceScale * Math.exp(-dy / 120);
      } else {
        v.count = drag.view.count * Math.exp(dx / 160);
      }
      clamp(); draw();
    };
    const onUp = (e: PointerEvent) => {
      pointers.delete(e.pointerId);
      if (!pointers.size) drag = null;
      if (alertPointerId === e.pointerId) {
        alertPointerId = null;
        canvas.style.cursor = stateRef.current.tool === "cursor" ? "grab" : "crosshair";
        const ad = alertDragRef.current;
        if (ad && ad.phase === "drag") {
          if (!ad.moved) {
            // plain click on the line: existing delete prompt
            setAD(null);
            const a = stateRef.current.alerts.find((x) => x.id === ad.id);
            if (a && onDeleteAlert && window.confirm(`Delete alert: ${ticker} ${a.direction} ${a.price}?`))
              onDeleteAlert(a.id);
          } else if (ad.price === ad.origPrice) {
            setAD(null); // dropped back where it started
          } else {
            // dropped: hold as pending until ✓ accept / ✕ discard
            setAD({ ...ad, phase: "pending" });
          }
        }
        if (e.pointerType !== "mouse") { cursorRef.current = null; draw(); }
        return;
      }
      if (drawDrag) {
        const pend = stateRef.current.pending;
        if (pend && drawDrag.moved) finishPending(pend); // click-drag placement
        // else: keep pending for click-click second point
        drawDrag = null;
      }
      if (moveDrag) {
        if (moveDrag.moved) {
          undoRef.current.push(stateRef.current.drawings.map((d) => (d.id === moveDrag!.id ? moveDrag!.orig : d)));
          try { localStorage.setItem(`chart-drawings-${ticker}`, JSON.stringify(stateRef.current.drawings)); } catch { /* ignore */ }
        }
        moveDrag = null;
      }
      if (e.pointerType !== "mouse") { cursorRef.current = null; draw(); }
    };
    const onLeave = () => { cursorRef.current = null; draw(); };
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      viewRef.current.count *= Math.exp(e.deltaY / 300);
      clamp(); draw();
    };
    const onContext = (e: Event) => {
      if (stateRef.current.tool !== "cursor" || stateRef.current.pending) {
        e.preventDefault();
        setPending(null); setTool("cursor");
      }
    };
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (e.key === "Escape") {
        if (alertDragRef.current?.phase === "pending") { discardRef.current(); return; }
        setPending(null); setTool("cursor"); setMenuOpen(false);
      }
      if (e.key === "Enter" && alertDragRef.current?.phase === "pending") {
        e.preventDefault();
        void acceptRef.current();
        return;
      }
      if ((e.key === "Delete" || e.key === "Backspace") && stateRef.current.selectedId) {
        saveDrawings(stateRef.current.drawings.filter((d) => d.id !== stateRef.current.selectedId));
        setSelectedId(null);
      }
    };
    canvas.addEventListener("pointerdown", onDown);
    canvas.addEventListener("pointermove", onMove);
    canvas.addEventListener("pointerup", onUp);
    canvas.addEventListener("pointercancel", onUp);
    canvas.addEventListener("pointerleave", onLeave);
    canvas.addEventListener("wheel", onWheel, { passive: false });
    canvas.addEventListener("contextmenu", onContext);
    window.addEventListener("keydown", onKey);
    return () => {
      ro.disconnect();
      canvas.removeEventListener("pointerdown", onDown);
      canvas.removeEventListener("pointermove", onMove);
      canvas.removeEventListener("pointerup", onUp);
      canvas.removeEventListener("pointercancel", onUp);
      canvas.removeEventListener("pointerleave", onLeave);
      canvas.removeEventListener("wheel", onWheel);
      canvas.removeEventListener("contextmenu", onContext);
      window.removeEventListener("keydown", onKey);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [candles, avgCost, showCost, calc, ind, drawings, selectedId, pending, tool, ticker, canvasH, alerts, onCreateAlert, onDeleteAlert, onMoveAlert]);

  const undo = () => {
    const prev = undoRef.current.pop();
    if (prev) {
      setDrawings(prev); setSelectedId(null);
      try { localStorage.setItem(`chart-drawings-${ticker}`, JSON.stringify(prev)); } catch { /* ignore */ }
    }
  };
  const activeCount = Object.values(ind).filter(Boolean).length;

  // y-position of the pending alert line, for the ✓/✕ overlay on the line
  let pendingY: number | null = null;
  let pendingTop = 2;
  if (alertDrag?.phase === "pending" && candles.length) {
    const view = viewRef.current;
    const sIdx = Math.max(0, Math.floor(view.start));
    const eIdx = Math.min(candles.length, Math.ceil(view.start + view.count));
    const vis = candles.slice(sIdx, eIdx);
    if (vis.length) {
      let lo = Math.min(...vis.map((c) => c.l)), hi = Math.max(...vis.map((c) => c.h));
      if (showCost && avgCost) { lo = Math.min(lo, avgCost); hi = Math.max(hi, avgCost); }
      const midP = (lo + hi) / 2;
      const sp = Math.max((hi - lo) * 1.08, hi * 0.01) / view.priceScale;
      lo = midP - sp / 2 + view.priceShift; hi = midP + sp / 2 + view.priceShift;
      const mainH = canvasH - 24 - panels * 88;
      const priceH = mainH - (ind.volume ? mainH * 0.14 : 0);
      pendingY = priceH - ((alertDrag.price - lo) / (hi - lo)) * priceH;
      // pill is 28px tall, centred on the line, clamped inside the plot
      pendingTop = Math.min(Math.max(pendingY - 14, 2), Math.max(2, priceH - 30));
    }
  }
  const fpBtn = (p: number) => p.toFixed(p >= 1 ? 2 : p >= 0.1 ? 3 : 4);
  // cursor price tag: 18px tall (same as axis tags), centred on the
  // cursor price, clamped inside the price plot; sits in the axis area
  const edgeMainH = canvasH - 24 - panels * 88;
  const edgePriceH = edgeMainH - (ind.volume ? edgeMainH * 0.14 : 0);
  const edgeTop = edgeBtn
    ? Math.min(Math.max(edgeBtn.y - 9, 0), Math.max(0, edgePriceH - 18))
    : 0;

  return (
    <div>
      <div className="row wrapflex chart-tools">
        <div className="ind-menu-wrap">
          <button className={menuOpen ? "chip active" : "chip"} onClick={() => setMenuOpen((o) => !o)}>
            Indicators ({activeCount}) ▾
          </button>
          {menuOpen && (
            <div className="ind-menu">
              {IND_LABELS.map(([key, label]) => (
                <label key={key} className="ind-item">
                  <input
                    type="checkbox" checked={ind[key]}
                    onChange={(e) => setInd({ ...ind, [key]: e.target.checked })}
                  /> {label}
                </label>
              ))}
              <div className="muted small ind-note">
                Computed from loaded candles; long MAs need enough bars. VWAP anchors to the first visible candle.
              </div>
            </div>
          )}
        </div>
        <span className="tool-sep" />
        {TOOLS.map(([t, icon, title]) => (
          <button
            key={t} title={title} aria-label={title}
            className={tool === t ? "chip active tool-btn" : "chip tool-btn"}
            onClick={() => { setTool(t); setPending(null); }}
          >{icon}</button>
        ))}
        <span className="tool-sep" />
        <button className="chip" title="Undo last drawing change" onClick={undo}>↩ Undo</button>
        <button
          className="chip" title="Delete selected drawing" disabled={!selectedId}
          onClick={() => { saveDrawings(drawings.filter((d) => d.id !== selectedId)); setSelectedId(null); }}
        ><svg width="13" height="13" viewBox="0 0 16 16" aria-hidden="true" style={{ verticalAlign: "-2px" }}><path d="M2 4h12M6.5 4V2.5h3V4M3.5 4l.8 9.5h7.4L12.5 4M6.2 6.5v5M9.8 6.5v5" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round"/></svg></button>
        <button
          className="chip" title={`Clear all drawings for ${ticker}`} disabled={!drawings.length}
          onClick={() => { saveDrawings([]); setSelectedId(null); }}
        >Clear</button>
        {tool !== "cursor" && (
          <span className="muted small">
            {pending ? "Click / drag to set the second point · Esc cancels" : "Click or drag on the chart to place · Esc cancels"}
          </span>
        )}
      </div>
      <div
        style={{ position: "relative" }}
        onPointerMove={(e) => {
          if (alertDragRef.current) return; // no edge button while moving an alert
          const rect = (e.currentTarget as HTMLDivElement).getBoundingClientRect();
          const px = e.clientX - rect.left, py = e.clientY - rect.top;
          const plotW = rect.width - 64;
          const nPanels = (ind.rsi ? 1 : 0) + (ind.macd ? 1 : 0);
          const mainH = canvasH - 24 - nPanels * 88;
          const priceH = mainH - (ind.volume ? mainH * 0.14 : 0);
          if (px > plotW + 30 || py < 0 || py > priceH || !candles.length) return;
          const view = viewRef.current;
          const sIdx = Math.max(0, Math.floor(view.start));
          const eIdx = Math.min(candles.length, Math.ceil(view.start + view.count));
          const vis = candles.slice(sIdx, eIdx);
          if (!vis.length) return;
          let lo = Math.min(...vis.map((c) => c.l)), hi = Math.max(...vis.map((c) => c.h));
          if (showCost && avgCost) { lo = Math.min(lo, avgCost); hi = Math.max(hi, avgCost); }
          const midP = (lo + hi) / 2;
          const sp = Math.max((hi - lo) * 1.08, hi * 0.01) / view.priceScale;
          lo = midP - sp / 2 + view.priceShift; hi = midP + sp / 2 + view.priceShift;
          const price = lo + ((priceH - py) / priceH) * (hi - lo);
          if (hideTimer.current) clearTimeout(hideTimer.current);
          setEdgeBtn({ y: py, price });
        }}
        onPointerLeave={() => {
          if (hideTimer.current) clearTimeout(hideTimer.current);
          hideTimer.current = setTimeout(() => setEdgeBtn(null), 2500);
        }}
        onPointerUp={(e) => {
          // keep the button tappable briefly after a touch drag ends
          if (e.pointerType !== "mouse") {
            if (hideTimer.current) clearTimeout(hideTimer.current);
            hideTimer.current = setTimeout(() => setEdgeBtn(null), 4000);
          }
        }}
      >
        <canvas
          ref={canvasRef}
          style={{
            width: "100%", height: canvasH, touchAction: "none", display: "block",
            cursor: tool === "cursor" ? "grab" : "crosshair",
          }}
        />
        {edgeBtn && !alertDrag && (
          <div
            className="cursor-price-tag"
            style={{ top: edgeTop }}
            onPointerDown={(e) => e.stopPropagation()}
          >
            <span className="cursor-price-num">{fpBtn(edgeBtn.price)}</span>
            {onCreateAlert && (
              <button
                className="cursor-price-bell"
                title={`Set price alert at ${fpBtn(edgeBtn.price)}`}
                aria-label={`Set price alert at ${edgeBtn.price.toFixed(2)}`}
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  const p = edgeBtn.price;
                  onCreateAlert(Number(p.toFixed(p < 10 ? 3 : 2)));
                }}
              ><svg width="12" height="12" viewBox="0 0 16 16" aria-hidden="true"><path className="bell-body" d="M8 1.8a.8.8 0 0 1 .8.8c1.8.4 2.8 1.8 2.8 3.8v2.1l1 2.1H3.4l1-2.1V6.4c0-2 1-3.4 2.8-3.8A.8.8 0 0 1 8 1.8Z"/><path className="bell-clapper" d="M6.5 12.4a1.6 1.6 0 0 0 3 0Z"/></svg></button>
            )}
          </div>
        )}
        {alertDrag?.phase === "pending" && pendingY != null && (
          <div
            className="alert-confirm"
            style={{ top: pendingTop }}
            onPointerDown={(e) => e.stopPropagation()}
          >
            <span className="alert-confirm-price"><svg width="11" height="11" viewBox="0 0 16 16" aria-hidden="true"><path fill="currentColor" d="M8 1.6a.9.9 0 0 1 .9.9c1.9.4 3 1.9 3 4v2.2l1.1 2.3H3L4.1 8.7V6.5c0-2.1 1.1-3.6 3-4A.9.9 0 0 1 8 1.6Z"/><path fill="currentColor" d="M6.4 12.6a1.7 1.7 0 0 0 3.2 0Z"/></svg>${fpBtn(alertDrag.price)}</span><span className="alert-confirm-sep" />
            <button
              className="alert-confirm-yes" disabled={alertSaving}
              title="Accept new alert price (Enter)" aria-label="Accept new alert price"
              onClick={() => void acceptAlertMove()}
            ><svg width="13" height="13" viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 8.5 6 12 13.5 4" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"/></svg></button>
            <button
              className="alert-confirm-no" disabled={alertSaving}
              title="Discard — keep original price (Esc)" aria-label="Discard alert price change"
              onClick={discardAlertMove}
            ><svg width="12" height="12" viewBox="0 0 16 16" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round"/></svg></button>
          </div>
        )}
      </div>
    </div>
  );
}
