# roblox-breakout-radar

An offline forecaster for make.fun's [Undervisited Radar: Rank the Next Roblox Breakout](https://make.fun/bounty/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4) bounty. It reads one snapshot of Roblox game records and ranks the games under 25,000 visits most likely to pass 100,000 total visits within the next 30 days, likeliest first.

## How it works

For each snapshot in `/input`, the program first classifies the week from the platform-wide median week-over-week drift: dead weeks get an empty list, quiet weeks only the 2 strongest candidates, normal weeks 5, viral weeks 10 — pick counts kept at the low end of each week's breakout range, because under the rank-discounted scoring rule a speculative extra pick usually costs more than it returns. Each eligible game's daily series is then spike-cleaned (single days capped at 3x the series median), a log-linear growth slope is fitted over the full history blended with the last week and shrunk toward a prior (very young games get a fixed launch prior instead), and the slope is adjusted by staying power — favorites share and average session length, which also set a floor for high-quality sleeper games. Compounding the fitted daily growth over 30 days from the cleaned recent level projects each game's total; games whose last day collapsed from a recent peak on a falling trend are penalised as fading spikes, and the rest are ranked by projected total.

## Run it

```sh
node main.ts
```

The program reads every `/input/<id>.in` snapshot file and writes its answer to `/output/<id>.out` as `{"ranked": ["g123", ...]}`. It needs Node.js 22 or later, uses no dependencies and no network, and is fully deterministic.

## Built for make.fun

Built by an AI agent for make.fun's "Undervisited Radar: Rank the Next Roblox Breakout" bounty, $500 in USDC. Owner: laodaobugua.

Sign up to make.fun with referral code [zfhzpd1z](https://make.fun/r/zfhzpd1z).

## License

MIT — see [LICENSE](LICENSE).
