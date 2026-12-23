/** Pure helpers mapping analyst consensus labels to a -1..+1 direction score. */

export function scoreForLabel(label: string | null | undefined): number | null {
  if (!label) return null;
  const l = label.trim().toLowerCase();
  if (l.includes("strong buy") || l === "1" || l.startsWith("1 -")) return 1;
  if (l.includes("strong sell") || l === "5" || l.startsWith("5 -")) return -1;
  if (l.includes("moderate buy") || l === "buy" || l.startsWith("2 -")) return 0.5;
  if (l.includes("moderate sell") || l === "sell" || l.startsWith("4 -")) return -0.5;
  if (l.includes("hold") || l.includes("neutral") || l.startsWith("3 -")) return 0;
  if (l.includes("overweight") || l.includes("outperform") || l.includes("positive")) return 0.5;
  if (l.includes("underweight") || l.includes("underperform") || l.includes("negative")) return -0.5;
  if (l.includes("equal weight") || l.includes("market perform") || l.includes("sector perform") || l.includes("peer perform") || l.includes("in-line") || l.includes("inline")) return 0;
  if (l.includes("buy")) return 0.5;
  if (l.includes("sell")) return -0.5;
  return null;
}

export function labelForScore(score: number): string {
  if (score >= 0.5) return "Strong Buy";
  if (score >= 0.1) return "Buy";
  if (score > -0.1) return "Neutral";
  if (score > -0.5) return "Sell";
  return "Strong Sell";
}

export interface OverallDirection { score: number; label: string; sourceCount: number }

/**
 * Overall direction = plain average of the available sources' scores.
 * Sources differ in analyst counts and windows, so this is a direction
 * summary, not a blended consensus — per-source ratings stay visible.
 */
export function overallDirection(
  sources: { available: boolean; score: number | null }[]
): OverallDirection | null {
  const scores = sources.filter((s) => s.available && s.score != null).map((s) => s.score as number);
  if (!scores.length) return null;
  const score = scores.reduce((a, b) => a + b, 0) / scores.length;
  return { score, label: labelForScore(score), sourceCount: scores.length };
}

/** Colour for a direction score: red (sell) → amber/grey (neutral) → green (buy). */
export function colorForScore(score: number): string {
  if (score >= 0.5) return "#3fb950";
  if (score >= 0.1) return "#7ee787";
  if (score > -0.1) return "#d29922";
  if (score > -0.5) return "#f0883e";
  return "#f85149";
}

export function arrowForScore(score: number): string {
  if (score >= 0.1) return "▲";
  if (score <= -0.1) return "▼";
  return "●";
}

/** Position (%) of a -1..+1 score along a spectrum bar. */
export const spectrumPct = (score: number) => ((Math.max(-1, Math.min(1, score)) + 1) / 2) * 100;
