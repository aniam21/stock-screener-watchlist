"use client";
import { useEffect, useRef } from "react";
import type { Candle } from "@/lib/types";

interface View { start: number; count: number; priceScale: number; priceShift: number }

/**
 * Interactive candlestick chart (canvas):
 * drag to pan · drag price axis to stretch Y · drag time axis to stretch X ·
 * pinch or Ctrl+scroll to zoom · shaded extended-hours bars · MA20/MA50 ·
 * volume · optional average-cost line.
 */
export default function Chart({
  candles, avgCost, showCost, initialCount, height = 380, resetKey,
}: {
  candles: Candle[]; avgCost: number | null; showCost: boolean;
  initialCount: number; height?: number; resetKey: string;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const cursorRef = useRef<{ x: number; y: number } | null>(null);
  const viewRef = useRef<View>({ start: 0, count: 60, priceScale: 1, priceShift: 0 });
  const drawRef = useRef<() => void>(() => {});

  useEffect(() => {
    const count = Math.min(initialCount, Math.max(candles.length, 1));
    viewRef.current = { start: Math.max(0, candles.length - count), count, priceScale: 1, priceShift: 0 };
    drawRef.current();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resetKey, candles.length]);

  useEffect(() => {
    const canvas = canvasRef.current!;
    const ctx = canvas.getContext("2d")!;
    const AXIS_R = 64, AXIS_B = 24;

    function draw() {
      const dpr = window.devicePixelRatio || 1;
      const w = canvas.clientWidth, h = canvas.clientHeight;
      if (canvas.width !== w * dpr) { canvas.width = w * dpr; canvas.height = h * dpr; }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);
      const plotW = w - AXIS_R, plotH = h - AXIS_B;
      const volH = plotH * 0.14, priceH = plotH - volH;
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
      const x = (i: number) => ((start + i - view.start + 0.5) / view.count) * plotW;
      const bw = Math.max(1, (plotW / view.count) * 0.65);
      const y = (p: number) => priceH - ((p - lo) / (hi - lo)) * priceH;
      const maxVol = Math.max(...vis.map((c) => c.v), 1);

      // extended-hours shading
      ctx.fillStyle = "rgba(88,101,242,0.10)";
      vis.forEach((c, i) => { if (c.ext) ctx.fillRect(x(i) - plotW / view.count / 2, 0, plotW / view.count, plotH); });

      // grid + price axis
      ctx.font = "11px system-ui"; ctx.textBaseline = "middle";
      for (let g = 0; g <= 5; g++) {
        const p = lo + ((hi - lo) * g) / 5, yy = y(p);
        ctx.strokeStyle = "rgba(139,148,158,0.15)";
        ctx.beginPath(); ctx.moveTo(0, yy); ctx.lineTo(plotW, yy); ctx.stroke();
        ctx.fillStyle = "#8b949e"; ctx.fillText(p.toFixed(p < 10 ? 3 : 2), plotW + 6, yy);
      }
      // time axis
      const labelEvery = Math.max(1, Math.floor(vis.length / 6));
      ctx.fillStyle = "#8b949e";
      vis.forEach((c, i) => {
        if (i % labelEvery !== 0) return;
        const d = new Date(c.t * 1000);
        const label = view.count > 200
          ? d.toLocaleDateString(undefined, { month: "short", year: "2-digit" })
          : d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
        ctx.fillText(label, Math.min(x(i) - 18, plotW - 44), plotH + 12);
      });

      // volume + candles
      vis.forEach((c, i) => {
        const up = c.c >= c.o, col = up ? "#2ea043" : "#f85149";
        ctx.fillStyle = up ? "rgba(46,160,67,0.45)" : "rgba(248,81,73,0.45)";
        const vh = (c.v / maxVol) * volH;
        ctx.fillRect(x(i) - bw / 2, plotH - vh, bw, vh);
        ctx.strokeStyle = col; ctx.fillStyle = col;
        ctx.beginPath(); ctx.moveTo(x(i), y(c.h)); ctx.lineTo(x(i), y(c.l)); ctx.stroke();
        const top = y(Math.max(c.o, c.c)), bot = y(Math.min(c.o, c.c));
        ctx.fillRect(x(i) - bw / 2, top, bw, Math.max(1, bot - top));
      });

      // moving averages (over full series)
      const ma = (period: number, color: string) => {
        ctx.strokeStyle = color; ctx.lineWidth = 1.2; ctx.beginPath();
        let started = false, sum = 0;
        for (let i = 0; i < candles.length; i++) {
          sum += candles[i].c;
          if (i >= period) sum -= candles[i - period].c;
          if (i < period - 1 || i < start || i >= end) continue;
          const px = x(i - start), py = y(sum / period);
          if (!started) { ctx.moveTo(px, py); started = true; } else ctx.lineTo(px, py);
        }
        ctx.stroke(); ctx.lineWidth = 1;
      };
      ma(20, "#d29922"); ma(50, "#58a6ff");

      // average-cost line
      if (showCost && avgCost) {
        ctx.strokeStyle = "#bc8cff"; ctx.setLineDash([6, 4]);
        ctx.beginPath(); ctx.moveTo(0, y(avgCost)); ctx.lineTo(plotW, y(avgCost)); ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = "#bc8cff";
        ctx.fillText(`avg cost ${avgCost.toFixed(2)}`, 8, y(avgCost) - 8);
      }
      // last price
      const last = candles[candles.length - 1];
      if (last) {
        ctx.strokeStyle = "rgba(139,148,158,0.5)"; ctx.setLineDash([3, 3]);
        ctx.beginPath(); ctx.moveTo(0, y(last.c)); ctx.lineTo(plotW, y(last.c)); ctx.stroke();
        ctx.setLineDash([]);
      }

      // cursor crosshair + readout (date/time + OHLC, small, top-left)
      const cur = cursorRef.current;
      if (cur && cur.x >= 0 && cur.x <= plotW && cur.y >= 0 && cur.y <= plotH) {
        const idx = Math.min(candles.length - 1, Math.max(0, Math.floor(view.start + (cur.x / plotW) * view.count)));
        const c = candles[idx];
        if (c) {
          const cx = x(idx - start);
          const cy = Math.min(cur.y, priceH);
          ctx.strokeStyle = "rgba(139,148,158,0.45)"; ctx.setLineDash([4, 4]);
          ctx.beginPath(); ctx.moveTo(cx, 0); ctx.lineTo(cx, plotH); ctx.stroke();
          ctx.beginPath(); ctx.moveTo(0, cy); ctx.lineTo(plotW, cy); ctx.stroke();
          ctx.setLineDash([]);
          // cursor price tag on the price axis
          const cursorPrice = lo + ((priceH - cy) / priceH) * (hi - lo);
          const tag = cursorPrice.toFixed(cursorPrice < 10 ? 3 : 2);
          ctx.font = "11px system-ui";
          ctx.fillStyle = "#30363d";
          ctx.fillRect(plotW + 2, cy - 9, AXIS_R - 4, 18);
          ctx.fillStyle = "#e6edf3"; ctx.textBaseline = "middle";
          ctx.fillText(tag, plotW + 6, cy);

          const d = new Date(c.t * 1000);
          const step = candles.length > 1 ? candles[1].t - candles[0].t : 86400;
          const dateLabel = d.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" })
            + (step < 86400 ? " " + d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", hour12: false }) : "")
            + (c.ext ? " · ext" : "");
          const fp = (p: number) => p.toFixed(p < 10 ? 3 : 2);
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

    // ---- interaction ----
    const pointers = new Map<number, { x: number; y: number }>();
    let drag: { mode: "pan" | "y" | "x"; x: number; y: number; view: View } | null = null;
    let pinchDist = 0;

    const clamp = () => {
      const v = viewRef.current;
      v.count = Math.min(Math.max(v.count, 5), Math.max(candles.length, 5));
      v.start = Math.min(Math.max(v.start, -v.count * 0.2), Math.max(0, candles.length - v.count * 0.2));
      v.priceScale = Math.min(Math.max(v.priceScale, 0.2), 8);
    };
    const onDown = (e: PointerEvent) => {
      cursorRef.current = { x: e.offsetX, y: e.offsetY };
      canvas.setPointerCapture(e.pointerId);
      pointers.set(e.pointerId, { x: e.offsetX, y: e.offsetY });
      if (pointers.size === 2) {
        const [a, b] = [...pointers.values()];
        pinchDist = Math.hypot(a.x - b.x, a.y - b.y);
        drag = null;
      } else {
        const plotW = canvas.clientWidth - AXIS_R, plotH = canvas.clientHeight - AXIS_B;
        const mode = e.offsetX > plotW ? "y" : e.offsetY > plotH ? "x" : "pan";
        drag = { mode, x: e.offsetX, y: e.offsetY, view: { ...viewRef.current } };
      }
    };
    const onMove = (e: PointerEvent) => {
      cursorRef.current = { x: e.offsetX, y: e.offsetY };
      if (!pointers.has(e.pointerId)) { draw(); return; } // hover readout
      pointers.set(e.pointerId, { x: e.offsetX, y: e.offsetY });
      const v = viewRef.current;
      if (pointers.size === 2 && pinchDist > 0) {
        const [a, b] = [...pointers.values()];
        const d = Math.hypot(a.x - b.x, a.y - b.y);
        v.count *= pinchDist / Math.max(d, 1);
        pinchDist = d; clamp(); draw();
        return;
      }
      if (!drag) return;
      const plotW = canvas.clientWidth - AXIS_R, plotH = canvas.clientHeight - AXIS_B;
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
      if (e.pointerType !== "mouse") { cursorRef.current = null; draw(); }
    };
    const onLeave = () => { cursorRef.current = null; draw(); };
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      viewRef.current.count *= Math.exp(e.deltaY / 300);
      clamp(); draw();
    };
    canvas.addEventListener("pointerdown", onDown);
    canvas.addEventListener("pointermove", onMove);
    canvas.addEventListener("pointerup", onUp);
    canvas.addEventListener("pointercancel", onUp);
    canvas.addEventListener("pointerleave", onLeave);
    canvas.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      ro.disconnect();
      canvas.removeEventListener("pointerdown", onDown);
      canvas.removeEventListener("pointermove", onMove);
      canvas.removeEventListener("pointerup", onUp);
      canvas.removeEventListener("pointercancel", onUp);
      canvas.removeEventListener("pointerleave", onLeave);
      canvas.removeEventListener("wheel", onWheel);
    };
  }, [candles, avgCost, showCost]);

  return <canvas ref={canvasRef} style={{ width: "100%", height, touchAction: "none", cursor: "grab", display: "block" }} />;
}
