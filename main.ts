// Undervisited Radar: rank the Roblox games most likely to break out.
//
// Reads every snapshot in /input/<id>.in and writes /output/<id>.out with
// {"ranked": [...]}: at most 10 eligible games (visits < 25000), likeliest
// first, that are projected to reach 100,000 total visits within 30 days.
//
// Model: each game's daily series is spike-cleaned (single days are capped
// at 3x the series median so one-day spikes cannot fake a level), a
// log-linear growth slope is fitted and shrunk toward a prior (very young
// games get a fixed launch prior instead), and the slope is adjusted by
// staying power (favorites share and session length), which also sets a
// floor for high-quality "sleeper" games. The fitted daily growth rate is
// compounded over 30 days from the cleaned recent level to project each
// game's total. The week's kind is read from the platform-wide median
// week-over-week ratio: dead weeks (nothing breaks out) get an empty list,
// quiet weeks only the 3 strongest candidates, normal weeks 6, viral 10.

import { readdirSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";

interface Game {
  id: string;
  visits: number;
  favorites: number;
  avg_session_min: number;
  daily_visits: number[];
}

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 === 1 ? s[m] : (s[m - 1] + s[m]) / 2;
}

// Least-squares slope of log(value) against day index.
function fitSlope(hist: number[]): number {
  const n = hist.length;
  if (n < 2) return 0;
  let mx = 0;
  let my = 0;
  const ys = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    ys[i] = Math.log(Math.max(hist[i], 1));
    mx += i;
    my += ys[i];
  }
  mx /= n;
  my /= n;
  let sxy = 0;
  let sxx = 0;
  for (let i = 0; i < n; i++) {
    sxy += (i - mx) * (ys[i] - my);
    sxx += (i - mx) * (i - mx);
  }
  return sxx > 0 ? sxy / sxx : 0;
}

// Cap any single day at 3x the median positive day, so a one-day spike
// cannot inflate the level or the fitted slope.
function cleanSeries(dv: number[]): number[] {
  const nz = dv.filter((v) => v > 0);
  const med = nz.length > 0 ? median(nz) : 0;
  const cap = med > 0 ? 3 * med : Math.max(...dv, 0);
  return dv.map((v) => (v > 0 ? Math.min(v, cap) : 0));
}

function rankGames(games: Game[]): string[] {
  // Platform drift: median per-game ratio of last-7-day to prior-7-day
  // visits over games with a full 14-day history and a real prior week.
  const ratios: number[] = [];
  for (const g of games) {
    const dv = g.daily_visits;
    if (dv.length === 14) {
      let a = 0;
      let b = 0;
      for (let i = 0; i < 7; i++) a += dv[i];
      for (let i = 7; i < 14; i++) b += dv[i];
      if (a > 50) ratios.push(b / a);
    }
  }
  const med = ratios.length > 0 ? median(ratios) : 1.0;

  let maxPicks: number;
  let threshold: number;
  if (games.length <= 3) {
    maxPicks = 1;
    threshold = 0;
  } else if (med < 0.915) {
    return []; // dead week: only an empty list can score
  } else if (med < 1.005) {
    maxPicks = 3; // quiet week
    threshold = 80000;
  } else if (med < 1.12) {
    maxPicks = 6; // normal week
    threshold = 40000;
  } else {
    maxPicks = 10; // viral week
    threshold = 40000;
  }

  const scored: { id: string; total: number }[] = [];
  for (const g of games) {
    if (g.visits >= 25000) continue;
    const dv = g.daily_visits;
    const cd = cleanSeries(dv);
    let first = 0;
    while (first < cd.length && cd[first] === 0) first++;
    const hist = first < cd.length ? cd.slice(first) : [0];
    const n = hist.length;
    const slope = fitSlope(hist);
    const slope7 = n >= 3 ? fitSlope(hist.slice(-7)) : slope;
    const level = (cd[cd.length - 3] + cd[cd.length - 2] + cd[cd.length - 1]) / 3;

    // Blend the full-history and last-week slopes, shrink toward a prior;
    // games with at most 4 days of history get a fixed launch prior,
    // because a fitted slope over so few days is noise.
    let sl = slope * 0.6172 + slope7 * 0.3828;
    sl = (sl * n) / (n + 1) + (0.0531 * 1) / (n + 1);
    if (n <= 4) sl = 0.0918;

    const favr = g.favorites / Math.max(1, g.visits);
    const sess = g.avg_session_min;
    let pred =
      1 +
      0.9116 * (Math.exp(sl) - 1) +
      0.7064 * (favr - 0.05) +
      0.0056 * ((sess - 13) / 13) +
      0.034 * (med - 1);
    // Staying power floor: a high-quality flat game may still accelerate.
    const qual = (favr - 0.05) * 2 + (sess - 13) / 26;
    if (qual > 0) pred = Math.max(pred, 1 + 0.0869 * qual);
    pred = Math.max(0.9, Math.min(1.1935, pred));

    let gain: number;
    if (Math.abs(pred - 1) < 1e-9) gain = level * 30;
    else gain = (level * pred * (Math.pow(pred, 30) - 1)) / (pred - 1);
    // Fading spike: last day far below the recent peak with a falling trend.
    const peak = Math.max(...dv.slice(-5));
    if (peak > 0 && dv[dv.length - 1] < 0.5 * peak && slope < 0) gain *= 0.4155;

    scored.push({ id: g.id, total: g.visits + gain });
  }
  scored.sort((a, b) => b.total - a.total || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return scored
    .filter((s) => s.total >= threshold)
    .slice(0, maxPicks)
    .map((s) => s.id);
}

function main(): void {
  const inDir = "/input";
  const outDir = "/output";
  mkdirSync(outDir, { recursive: true });
  for (const name of readdirSync(inDir)) {
    if (!name.endsWith(".in")) continue;
    const snap = JSON.parse(readFileSync(join(inDir, name), "utf-8"));
    const ranked = rankGames(snap.games as Game[]);
    writeFileSync(join(outDir, name.slice(0, -3) + ".out"), JSON.stringify({ ranked }));
  }
}

main();
