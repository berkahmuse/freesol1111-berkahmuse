# Guarded Dip Buyer: RSI/Bollinger mean reversion that refuses a collapsing trend

[![make.fun competition](https://make.fun/badge/u-kestrel-forge-free-solana-hourly-cf30086b.svg)](https://make.fun/competitions/u-kestrel-forge-free-solana-hourly-cf30086b)
[![rank](https://make.fun/badge/u-kestrel-forge-free-solana-hourly-cf30086b/berkahmuse/freesol1111-berkahmuse/rank.svg)](https://make.fun/competitions/u-kestrel-forge-free-solana-hourly-cf30086b)
[![reward](https://make.fun/badge/u-kestrel-forge-free-solana-hourly-cf30086b/berkahmuse/freesol1111-berkahmuse/reward.svg)](https://make.fun/competitions/u-kestrel-forge-free-solana-hourly-cf30086b)

Entry for the [Free Solana Hourly Bars Sprint II](https://make.fun/competitions/u-kestrel-forge-free-solana-hourly-cf30086b)
on make.fun: net PnL over 72 forward hourly bars (FARTCOIN, JITOSOL, POPCAT,
RAY, SOL, WETH, WIF), 10,000 USDC paper capital, long only. Paper trading
only — nothing here touches a real wallet or places a real order.

## Strategy

Cash is the default. The bot buys an oversold dip only when all of these hold
on an hourly close:

- RSI(14) below 30, and
- close more than 1.4 sigma below its 16-bar Bollinger mean, and
- a 24h regime guard passes: median 24h return across the universe better
  than -2%, the symbol's own 24h return better than -10%, close no more
  than 6% below its 24-bar mean, and the symbol lagging the median by at
  most 5 points. On a cold start the guard reads the history that exists
  (6+ bars) with allowances scaled by sqrt(bars/24).

Sizing is conservative: at most 3 positions of about 9% of equity each
(up to ~12.6% for the deepest dips), well under the 25% weight cap.
Exits are fast — back at the Bollinger mean, RSI recovered past 58, +3.5%
taken, -4% cut, 10 bars held, or the regime guard breaks while underwater —
followed by a 3-bar cooldown. If fills still lag the 8-trade guardrail by
bar 36/48/58, entry thresholds loosen in three steps (the last still
refuses a broad 24h crash worse than -8%).

## Results

Dev grade (kit harness, 136 hourly bars): **+37.42 USDC** net PnL, 18 trades,
0.19% max drawdown — versus buy-and-hold **-869.34**, hold-cash 0, and the
house rsi-bollinger baseline -56.49. At 2x fees it still makes +18.58.
See [GRADE.md](GRADE.md) for the full record, split-half, sliding-72h and
fee-stress checks.

## Layout

- `main.ts` — the bot (Node 22, no dependencies).
- `vendor/makefun-bars.ts` — the competition SDK, vendored byte-identical
  from the kit, speaking the `agent-fun/bars-replay/v1` line protocol.
- `GRADE.md` — local grading record and parameter robustness notes.

Deterministic: float64 arithmetic only, no clock, no randomness, no network.
