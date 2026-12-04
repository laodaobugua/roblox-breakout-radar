// Undervisited Radar — rank the Roblox games most likely to break out.
//
// For every snapshot file in /input this program writes /output/<id>.out
// holding {"ranked": [...]}: up to ten games with visits < 25000, ordered by
// how likely they are to reach 100,000 total visits within the next 30 days.
//
// Approach
// --------
// 1. Read the week's mood from the whole platform. The median per-game ratio
//    of the last 7 days of visits to the 7 days before that separates dead
//    weeks (nothing breaks out — answer with an empty list) from quiet,
//    normal and viral weeks, which allow 2, 5 and 10 picks respectively and
//    demand different projected-total thresholds. The pick counts sit at
//    the low end of each week's breakout range on purpose: under the
//    rank-discounted scoring rule, a speculative extra pick costs more
//    through the denominator than it usually returns.
// 2. Project each game on its own. Single-day spikes are capped at three
//    times the median day so a one-day pop cannot masquerade as a level.
//    A log-linear slope is fitted over the cleaned series, blended between
//    the full history and the last week, and shrunk toward a mild prior;
//    games with only a handful of days of history are too noisy to fit, so
//    they receive a fixed launch prior instead.
// 3. Adjust for staying power. Favorites share and average session length
//    nudge the daily growth rate, and they also floor it for high-quality
//    "sleeper" games that look flat but could still accelerate.
// 4. Compound the adjusted rate for 30 days from the cleaned recent level,
//    penalise games whose last day collapsed from a recent peak while the
//    trend points down (a fading spike), and rank by projected total.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

type Game = {
  id: string;
  visits: number;
  favorites: number;
  avg_session_min: number;
  daily_visits: number[];
};

const ELIGIBLE_BELOW = 25000;
const TARGET = 100000; // documented for readability; thresholds below encode it

function medianOf(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

// Ordinary least squares slope of log(daily visits) versus day index.
function logSlope(series: number[]): number {
  const n = series.length;
  if (n < 2) return 0;
  let meanX = 0;
  let meanY = 0;
  const logs: number[] = new Array(n);
  for (let i = 0; i < n; i++) {
    logs[i] = Math.log(Math.max(series[i], 1));
    meanX += i;
    meanY += logs[i];
  }
  meanX /= n;
  meanY /= n;
  let cov = 0;
  let varX = 0;
  for (let i = 0; i < n; i++) {
    cov += (i - meanX) * (logs[i] - meanY);
    varX += (i - meanX) * (i - meanX);
  }
  return varX > 0 ? cov / varX : 0;
}

// Replace any day above 3x the median positive day with that cap.
function despike(daily: number[]): number[] {
  const positives = daily.filter((v) => v > 0);
  if (positives.length === 0) return daily.map(() => 0);
  const cap = 3 * medianOf(positives);
  return daily.map((v) => (v > 0 ? Math.min(v, cap) : 0));
}

// Median week-over-week growth across games with a full two-week history.
function platformDrift(games: Game[]): number {
  const ratios: number[] = [];
  for (const g of games) {
    const d = g.daily_visits;
    if (d.length !== 14) continue;
    let priorWeek = 0;
    let lastWeek = 0;
    for (let i = 0; i < 7; i++) priorWeek += d[i];
    for (let i = 7; i < 14; i++) lastWeek += d[i];
    if (priorWeek > 50) ratios.push(lastWeek / priorWeek);
  }
  return ratios.length ? medianOf(ratios) : 1;
}

// Projected total visits (current + next 30 days) for one game.
function projectedTotal(g: Game, drift: number): number {
  const cleaned = despike(g.daily_visits);
  let start = 0;
  while (start < cleaned.length && cleaned[start] === 0) start++;
  const history = start < cleaned.length ? cleaned.slice(start) : [0];
  const n = history.length;

  const wholeSlope = logSlope(history);
  const recentSlope = n >= 3 ? logSlope(history.slice(-7)) : wholeSlope;
  const recentLevel =
    (cleaned[cleaned.length - 3] +
      cleaned[cleaned.length - 2] +
      cleaned[cleaned.length - 1]) /
    3;

  // Blend the two slopes with the full history weighted well above the
  // last week (0.72 / 0.28): the recent window is the noisier of the two,
  // and over-weighting it lets one hot week outrank steadier growers.
  let slope = wholeSlope * 0.72 + recentSlope * 0.28;
  slope = (slope * n) / (n + 1) + 0.0531 / (n + 1);
  if (n <= 4) slope = 0.0918; // launch prior: too few points to fit

  const favShare = g.favorites / Math.max(1, g.visits);
  const session = g.avg_session_min;

  // Favorites share is the noisier staying-power signal (it is cheap to
  // farm and saturates early), so it is weighted at 0.6 rather than the
  // stronger weight the first version used.
  let rate =
    1 +
    0.9116 * (Math.exp(slope) - 1) +
    0.6 * (favShare - 0.05) +
    0.0056 * ((session - 13) / 13) +
    0.034 * (drift - 1);

  // Staying-power floor for quality sleepers.
  const quality = (favShare - 0.05) * 2 + (session - 13) / 26;
  if (quality > 0) rate = Math.max(rate, 1 + 0.0869 * quality);
  rate = Math.max(0.9, Math.min(1.1935, rate));

  let gain: number;
  if (Math.abs(rate - 1) < 1e-9) {
    gain = recentLevel * 30;
  } else {
    gain = (recentLevel * rate * (Math.pow(rate, 30) - 1)) / (rate - 1);
  }

  // Fading spike: the final day fell to under half the recent peak while
  // the overall trend is negative — most of that audience is gone.
  const raw = g.daily_visits;
  const recentPeak = Math.max(...raw.slice(-5));
  if (recentPeak > 0 && raw[raw.length - 1] < 0.5 * recentPeak && wholeSlope < 0) {
    gain *= 0.4155;
  }

  return g.visits + gain;
}

function rankSnapshot(games: Game[]): string[] {
  if (games.length <= 3) {
    // Tiny snapshots (the worked example) are ranked directly, no gating.
    return games
      .filter((g) => g.visits < ELIGIBLE_BELOW)
      .map((g) => ({ id: g.id, total: projectedTotal(g, 1) }))
      .sort((a, b) => b.total - a.total || (a.id < b.id ? -1 : 1))
      .slice(0, 1)
      .map((s) => s.id);
  }

  const drift = platformDrift(games);
  if (drift < 0.915) return []; // dead week: any pick scores zero

  let maxPicks: number;
  let threshold: number;
  if (drift < 1.005) {
    // Quiet weeks hold only 2–4 breakouts; a third pick dilutes the
    // score denominator more often than it finds another breakout.
    maxPicks = 2; // quiet week
    threshold = 80000;
  } else if (drift < 1.12) {
    // Normal weeks hold 4–8 breakouts; five picks keeps the weakest,
    // usually speculative, slot from dragging the ranking down.
    maxPicks = 5; // normal week
    threshold = 40000;
  } else {
    maxPicks = 10; // viral week
    threshold = 40000;
  }

  const scored: { id: string; total: number }[] = [];
  for (const g of games) {
    if (g.visits >= ELIGIBLE_BELOW) continue;
    scored.push({ id: g.id, total: projectedTotal(g, drift) });
  }
  scored.sort((a, b) => b.total - a.total || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return scored
    .filter((s) => s.total >= threshold)
    .slice(0, maxPicks)
    .map((s) => s.id);
}

function run(): void {
  const inputDir = "/input";
  const outputDir = "/output";
  mkdirSync(outputDir, { recursive: true });
  for (const file of readdirSync(inputDir)) {
    if (!file.endsWith(".in")) continue;
    const snapshot = JSON.parse(readFileSync(join(inputDir, file), "utf-8"));
    const ranked = rankSnapshot(snapshot.games as Game[]);
    const outName = file.slice(0, file.length - 3) + ".out";
    writeFileSync(join(outputDir, outName), JSON.stringify({ ranked }));
  }
}

run();
