// Dip buyer with a regime guard — mean reversion for hourly Solana bars.
// Coordinator revision after independent verification (dev +37.42 USDC,
// reproduced): documentation only, parameters unchanged from GRADE.md.
//
// Idea: oversold dips (RSI(14) < 30 and close more than 1.4 sigma below its
// 16-bar Bollinger mean) tend to snap back within hours, but only when the
// bigger trend is not collapsing. So every entry must also pass a 24h regime
// guard: the median 24h return across the universe may not be worse than
// -2%, the symbol's own 24h return may not be worse than -10%, and the close
// may not sit more than 6% below its 24-bar mean. Early in a cold-start
// window the guard reads whatever history exists (>= 6 bars) with the drop
// allowances scaled by sqrt(bars/24), so a fresh 72h window is guarded from
// the start instead of trading blind for a day.
//
// Cash is the default state. At most 3 positions, each about 9% of equity
// (up to ~12.6% for the deepest dips), far under the 25% weight cap. Exits
// are fast: back at the Bollinger mean, RSI recovered past 58, +3.5% taken,
// -4% cut, 10 bars held, or the regime guard breaks while underwater.
// A 3-bar cooldown after each exit keeps the bot from re-buying the same dip.
//
// Guardrail ladder: the contest needs at least 8 trades. If fills are still
// short of 8 by bar 36 / 48 / 58, entry thresholds loosen in three steps
// (the last still refuses a broad crash worse than -8% over 24h), so a quiet
// window cannot strand the entry below the minimum-trades bar.
//
// Deterministic: float64 arithmetic only, no clock, no randomness, no I/O
// beyond the bars protocol spoken by the vendored SDK.

import { runBars, type Bar, type BuyInput, type SellInput } from './vendor/makefun-bars.ts';

const RSI_PERIOD = 14;
const BOLL_PERIOD = 16;
const RSI_ENTRY = 30;
const Z_ENTRY = -1.4;
const RSI_EXIT = 58;
const MEAN_EXIT = 0.998; // exit once price is back at (just under) the mean
const TAKE_PROFIT = 0.035;
const STOP_LOSS = 0.04;
const MAX_HOLD_BARS = 10;
const COOLDOWN_BARS = 3;
const MAX_POSITIONS = 3;
const BASE_SIZE = 0.09; // fraction of equity per position
const GUARD_BARS = 24;
const BROAD_MAX_DROP = 0.02;
const OWN_MAX_DROP = 0.1;
const SMA_MAX_BELOW = 0.06;
const REL_MIN = -0.05; // symbol may lag the median 24h return by at most 5pts
const MAX_SLIPPAGE_BPS = 200;

interface Series {
  closes: number[];
  gain: number | null;
  loss: number | null;
  seedChanges: number[];
}

const series = new Map<string, Series>();
const entryBar = new Map<string, number>();
const cooldownUntil = new Map<string, number>();
let barIndex = -1; // decision bars seen (warm-up excluded)
let fillsSeen = 0;
let ordersSent = 0;

function pushClose(bar: Bar): void {
  let s = series.get(bar.symbol);
  if (s === undefined) {
    s = { closes: [], gain: null, loss: null, seedChanges: [] };
    series.set(bar.symbol, s);
  }
  const close = Number(bar.c);
  const prev = s.closes[s.closes.length - 1];
  s.closes.push(close);
  if (s.closes.length > 96) s.closes.shift();
  if (prev === undefined) return;
  const change = close - prev;
  const up = change > 0 ? change : 0;
  const down = change < 0 ? -change : 0;
  if (s.gain === null || s.loss === null) {
    s.seedChanges.push(change);
    if (s.seedChanges.length === RSI_PERIOD) {
      s.gain = s.seedChanges.reduce((a, x) => a + (x > 0 ? x : 0), 0) / RSI_PERIOD;
      s.loss = s.seedChanges.reduce((a, x) => a + (x < 0 ? -x : 0), 0) / RSI_PERIOD;
    }
  } else {
    s.gain = (s.gain * (RSI_PERIOD - 1) + up) / RSI_PERIOD;
    s.loss = (s.loss * (RSI_PERIOD - 1) + down) / RSI_PERIOD;
  }
}

function rsi(s: Series): number | null {
  if (s.gain === null || s.loss === null) return null;
  const moved = s.gain + s.loss;
  return moved === 0 ? 50 : (100 * s.gain) / moved;
}

function bollinger(s: Series): { mean: number; z: number } | null {
  if (s.closes.length < BOLL_PERIOD) return null;
  const win = s.closes.slice(-BOLL_PERIOD);
  const mean = win.reduce((a, x) => a + x, 0) / BOLL_PERIOD;
  const variance = win.reduce((a, x) => a + (x - mean) * (x - mean), 0) / BOLL_PERIOD;
  const sd = Math.sqrt(variance);
  const last = win[win.length - 1]!;
  return { mean, z: sd > 0 ? (last - mean) / sd : 0 };
}

interface Regime {
  broad: number; // median return over the guard lookback
  own: Map<string, number>;
  vsMean: Map<string, number>;
  scale: number; // sqrt(effective lookback / GUARD_BARS)
}

function regime(symbols: string[]): Regime | null {
  // Effective lookback: full 24 bars once available, otherwise the history
  // that exists, but never read a regime from fewer than 6 bars.
  let eff = GUARD_BARS;
  for (const symbol of symbols) {
    const n = series.get(symbol)?.closes.length ?? 0;
    eff = Math.min(eff, n - 1);
  }
  if (eff < 6) return null;
  const own = new Map<string, number>();
  const vsMean = new Map<string, number>();
  const returns: number[] = [];
  for (const symbol of symbols) {
    const closes = series.get(symbol)!.closes;
    const last = closes[closes.length - 1]!;
    const ret = last / closes[closes.length - 1 - eff]! - 1;
    own.set(symbol, ret);
    returns.push(ret);
    const win = closes.slice(-eff);
    const mean = win.reduce((a, x) => a + x, 0) / eff;
    vsMean.set(symbol, last / mean - 1);
  }
  returns.sort((a, b) => a - b);
  const broad = returns[Math.floor(returns.length / 2)]!;
  return { broad, own, vsMean, scale: Math.sqrt(eff / GUARD_BARS) };
}

function guardPasses(reg: Regime | null, symbol: string, relax: number): boolean {
  if (reg === null) return false;
  if (relax >= 3) return reg.broad > -0.08; // last ladder step: only a crash blocks
  if (relax === 2) return reg.broad > -BROAD_MAX_DROP * 2.2;
  return (
    reg.broad > -BROAD_MAX_DROP * reg.scale &&
    reg.own.get(symbol)! > -OWN_MAX_DROP * reg.scale &&
    reg.vsMean.get(symbol)! > -SMA_MAX_BELOW * reg.scale &&
    reg.own.get(symbol)! - reg.broad > REL_MIN
  );
}

await runBars({
  onBatch(state, batch) {
    for (const bar of batch.bars) pushClose(bar);
    fillsSeen += batch.fills.length;
    if (state.warmingUp) return [];
    barIndex += 1;

    const symbols = state.hello.symbols.map((s) => s.symbol);
    const fresh = new Set(batch.bars.map((b) => b.symbol));
    const reg = regime(symbols);

    // Minimum-trades ladder (see header): loosen only while fills lag.
    const activity = Math.max(fillsSeen, ordersSent);
    let relax = 0;
    if (activity < 8 && barIndex >= 58) relax = 3;
    else if (activity < 8 && barIndex >= 48) relax = 2;
    else if (activity < 8 && barIndex >= 36) relax = 1;
    const rsiEntry = relax === 3 ? Math.max(RSI_ENTRY + 21, 52) : RSI_ENTRY + relax * 7;
    const zEntry = relax === 3 ? Math.max(Z_ENTRY + 1.35, -0.4) : Z_ENTRY + relax * 0.45;

    const sells: SellInput[] = [];
    const buys: { symbol: string; depth: number }[] = [];

    for (const symbol of symbols) {
      const s = series.get(symbol);
      if (s === undefined || !fresh.has(symbol)) continue;
      const r = rsi(s);
      const boll = bollinger(s);
      if (r === null || boll === null) continue;
      const close = s.closes[s.closes.length - 1]!;
      const held = state.positions.get(symbol);

      if (held !== undefined) {
        if (!entryBar.has(symbol)) entryBar.set(symbol, barIndex);
        const pnl = Number(state.value(symbol, held.qty)) / Number(held.cost) - 1;
        const age = barIndex - entryBar.get(symbol)!;
        const regimeBroke = reg !== null && !guardPasses(reg, symbol, 0) && pnl < -0.01;
        if (
          r > RSI_EXIT ||
          close >= boll.mean * MEAN_EXIT ||
          pnl >= TAKE_PROFIT ||
          pnl <= -STOP_LOSS ||
          age >= MAX_HOLD_BARS ||
          regimeBroke
        ) {
          sells.push({ side: 'sell', symbol, qty: held.qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
          entryBar.delete(symbol);
          cooldownUntil.set(symbol, barIndex + COOLDOWN_BARS);
        }
        continue;
      }

      if (barIndex < (cooldownUntil.get(symbol) ?? -1)) continue;
      if (state.positions.size + buys.length >= MAX_POSITIONS) continue;
      if (r < rsiEntry && boll.z < zEntry && guardPasses(reg, symbol, relax)) {
        const depth = Math.min(1, Math.max(0, (-boll.z + zEntry) / 1.2));
        buys.push({ symbol, depth });
      }
    }

    const orders: (SellInput | BuyInput)[] = sells.slice(0, state.hello.caps.max_orders_per_bar);
    let cash = state.cash;
    const minNotional = BigInt(state.hello.fees.min_notional_quote_units);
    for (const { symbol, depth } of buys) {
      if (orders.length >= state.hello.caps.max_orders_per_bar) break;
      const target = BigInt(Math.floor(Number(state.equity) * BASE_SIZE * (1 + 0.4 * depth)));
      let slice = target;
      const room = state.weightRoom(symbol);
      if (slice > room) slice = room;
      if (slice > cash) slice = cash;
      if (slice < minNotional) continue;
      orders.push({ side: 'buy', symbol, notional_quote_units: slice, max_slippage_bps: MAX_SLIPPAGE_BPS });
      cash -= slice;
    }
    ordersSent += orders.length;
    return orders;
  },
});
