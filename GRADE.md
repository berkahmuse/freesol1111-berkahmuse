# Local grade (kit grade-local, process driver)

Competition `u-kestrel-forge-free-solana-hourly-cf30086b`, dev window
136 hourly bars, 10,000 USDC paper capital. Graded with the kit harness
(`node cli/makefun.mjs grade-local --kit . --bot <repo> --driver process`);
the bot ran twice with matching action logs (reproduced: true).

| Entry | Net PnL (USDC) | Trades | Max drawdown | Net PnL at 2x fees |
|---|---:|---:|---:|---:|
| **This bot** | **+37.415833** | 18 | 0.188% | +18.575538 |
| buy-and-hold baseline | -869.338396 | 7 | 10.918% | -887.597637 |
| hold-cash baseline | 0 | 0 | 0% | 0 |
| rsi-bollinger baseline | -56.488060 | 8 | 5.155% | -76.372017 |

Margin over buy-and-hold: **+906.754229 USDC**. Return +0.374%, Sharpe
0.066/bar, win rate 55.6%, fees paid 18.811226 USDC, exposure 2.28%,
5 distinct symbols, 0 rejected orders, guardrails compliant
(18 >= 8 trades, drawdown far under 25%). 90% bootstrap interval over
assets: [+14.22, +61.87] USDC. result_sha256
`73fd4bb7f1b3793d697c708f2aa804fc3bb3afc72d2951bf5e3e91a044efa8c8`
(process driver; the server docker grade records its own).

The dev window was a broad selloff (every symbol down 3-15%), so this
mostly proves the guard keeps the bot out of a falling market while still
harvesting a few snap-backs. It does not prove the final 72h window,
which does not exist yet.

## Robustness (independent Python replay of the same rules)

Approximate replay (next-open fills, 10bps fee + 5bps slippage, no pool
impact), used for parameter sweeps before the exact grade above:

- Split-half (cold start each half): first 68 bars +20.84 USDC / 12 trades,
  second 68 bars -54.19 / 10 trades; buy-and-hold -648.90 / -234.60.
  Honest read: the second half loses a little; the guard limits damage
  rather than guaranteeing profit.
- Sliding cold-start 72h windows (9 starts, 8 bars apart, mimicking the
  final window length): median -9.68, mean -11.24, range [-77.46, +20.84],
  ahead of buy-and-hold in 8 of 9, at least 10 trades in every window
  (the guardrail ladder works), worst window drawdown under 1%.
- Fee stress on the full dev window: 2x fees +23.22 (replay) / +18.58
  (exact harness), 3x fees -5.44 (replay).
- Parameter neighbours (replay, full dev): RSI entry 27/30/33 ->
  +17/+52/-2; z entry -1.7/-1.4/-1.2 -> +27/+52/+16 (at 9% size, 3 slots);
  broad guard -2%/-2.5%/-3.5% -> +52/+34/+34; guard lookback 18/24/36h ->
  +26/+52/+34; Bollinger 12/16/20 -> +5/+52/+28. The chosen point sits in
  a broad positive neighbourhood, not on a spike; RSI period 10 instead
  of 14 was the one clearly worse neighbour (-29), so 14 stays.
- A sweep of ~7,800 parameter combinations found no positive-dev variant
  without the regime guard and small sizing; unguarded dip-buying lost
  140-290 USDC on this window. Parameters were picked from the robust
  region (guard on, size 6-9%, at most 2-3 positions), not the dev peak.

## Parameters

RSI(14) < 30, Bollinger z(16) < -1.4, 24h regime guard (median > -2%,
own > -10%, vs 24-bar mean > -6%, relative lag > -5pts, partial-history
scaling sqrt(bars/24) from 6 bars), size 9% of equity x (1 + 0.4 x dip
depth), max 3 positions, exit at Bollinger mean x 0.998 / RSI > 58 /
+3.5% / -4% / 10 bars / guard break while underwater, 3-bar cooldown,
minimum-trades ladder at bars 36/48/58, slippage cap 200bps.
