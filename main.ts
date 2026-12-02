// Stocks Race 24h — trend-pullback bot for NVDAX / QQQX / SPYX / TSLAX.
//
// Idea (tuned on the frozen dev window, kept deliberately robust):
//   * Only trade WITH the slow trend: a symbol is tradeable when its trailing
//     240-minute return is above +0.2%. The dev window drifts up slowly and
//     every fast 1-minute system tested on it bled fees, so the bot waits for
//     the multi-hour trend and then trades inside it.
//   * Two entries inside an uptrend:
//       - trend ride: trailing 60-minute return above +1.0% (a real move, far
//         above the ~42 bps round-trip cost), and
//       - pullback: price dips 0.6% or more below its 30-minute high while the
//         last 15 minutes are still falling (buy the dip inside the trend).
//   * Exits: take-profit +2.5% on cost, a 1.5% trailing stop from the peak
//     since entry, or the 60-minute return turning below -0.6% (trend gone).
//     Plus a partial take-profit: sell half at +1.0% to bank a winner early.
//   * Pyramiding: up to two 15%-of-equity adds on renewed 60-minute strength
//     while the 240-minute trend holds, capped at 45% of equity per symbol.
//   * Risk: 30% of equity per fresh entry, 10-bar cool-down per symbol after
//     an exit, at most one decision per symbol per bar. No shorts, no leverage.
//   * Determinism: every decision is a pure function of the bars seen so far
//     (fixed symbol order, no clock, no randomness, no environment).
//
// Protocol: agent-fun/bars-replay/v1 via the kit SDK shim in vendor/.

import { runBars } from "./vendor/makefun-bars.ts";
import type { BarsState, Batch, OrderInput } from "./vendor/makefun-bars.ts";

const SYMBOLS = ["NVDAX", "QQQX", "SPYX", "TSLAX"];
const MICRO = 1_000_000n; // 1 USDC in quote units

// Tuned parameters (see header). Thresholds are fractions, not bps.
const TREND_240 = 0.002; // 240-min return must beat +0.2% to trade
const RIDE_60 = 0.01; // 60-min return above +1.0% = trend ride
const DIP_30 = 0.006; // dip 0.6% below the 30-min high = pullback buy
const TAKE_PROFIT = 0.025; // exit at +2.5% on cost
const PARTIAL_TP = 0.01; // sell half at +1.0%
const TRAIL_STOP = 0.015; // exit 1.5% below the peak since entry
const REVERSAL_60 = -0.006; // exit when 60-min return falls below -0.6%
const ENTRY_SIZE = 0.3; // 30% of equity per fresh entry
const ADD_SIZE = 0.15; // 15% of equity per pyramid add
const MAX_WEIGHT = 0.45; // never hold more than 45% of equity in one symbol
const MAX_ADDS = 2;
const COOLDOWN_BARS = 12; // revised from 10: same 22 trades, +$0.08 dev PnL
const MAX_SLIPPAGE_BPS = 400;

interface SymState {
  closes: number[]; // raw close prices, oldest first
  lastT: number; // t of the last bar folded in
  peak: number; // highest close since entry (0 when flat)
  tookPartial: boolean; // partial take-profit already taken on this position
  adds: number; // pyramid adds taken on this position
  coolUntil: number; // per-symbol bar count before re-entry is allowed
}

function freshSym(): SymState {
  return { closes: [], lastT: -1, peak: 0, tookPartial: false, adds: 0, coolUntil: -1 };
}

const sym = new Map<string, SymState>();
for (const s of SYMBOLS) sym.set(s, freshSym());

function ret(closes: number[], n: number): number {
  const L = closes.length;
  if (L <= n) return 0;
  return closes[L - 1] / closes[L - 1 - n] - 1;
}

await runBars({
  onBatch(state: BarsState, batch: Batch): OrderInput[] {
    if (state.warmingUp) return [];
    const orders: OrderInput[] = [];
    let spent = 0n; // buys decided in this reply, capped by cash on hand
    const cash = state.cash;

    for (const bar of batch.bars) {
      const s = bar.symbol;
      if (!sym.has(s)) continue;
      const st = sym.get(s)!;
      if (bar.t === st.lastT) continue; // same bar seen twice: never double-count
      st.lastT = bar.t;
      st.closes.push(Number(bar.c));
      const closes = st.closes;
      const n = closes.length;
      if (n < 241) continue; // need a full 240-bar trend window first
      const c = closes[n - 1];
      const r240 = ret(closes, 240);
      const r60 = ret(closes, 60);
      const r15 = ret(closes, 15);
      let hi30 = 0;
      for (let k = n - 31; k < n - 1; k++) if (closes[k] > hi30) hi30 = closes[k];

      const pos = state.positions.get(s);
      if (pos !== undefined) {
        const val = state.value(s, pos.qty);
        const cost = pos.cost;
        const pnl = cost > 0n ? Number(val) / Number(cost) - 1 : 0;
        if (c > st.peak) st.peak = c;
        const trail = st.peak > 0 ? c / st.peak - 1 : 0;
        // Bank half the winner early, once per position.
        if (pnl >= PARTIAL_TP && !st.tookPartial) {
          const half = pos.qty / 2n;
          if (half > 0n) {
            orders.push({ side: "sell", symbol: s, qty: half, max_slippage_bps: MAX_SLIPPAGE_BPS });
            st.tookPartial = true;
          }
          continue;
        }
        // Full exit: target hit, trailing stop hit, or the trend reversed.
        if (pnl >= TAKE_PROFIT || trail <= -TRAIL_STOP || r60 < REVERSAL_60) {
          orders.push({ side: "sell", symbol: s, qty: pos.qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
          st.peak = 0;
          st.tookPartial = false;
          st.adds = 0;
          st.coolUntil = n + COOLDOWN_BARS;
          continue;
        }
        // Pyramid: add on renewed strength while the slow trend holds.
        if (st.adds < MAX_ADDS && r60 > RIDE_60 && r240 > TREND_240) {
          const room = (state.equity * BigInt(Math.round(MAX_WEIGHT * 10000))) / 10000n - val;
          let add = (state.equity * BigInt(Math.round(ADD_SIZE * 10000))) / 10000n;
          if (add > room) add = room;
          const cashLeft = cash - spent;
          if (add > cashLeft) add = cashLeft;
          if (add >= MICRO) {
            orders.push({ side: "buy", symbol: s, notional_quote_units: add, max_slippage_bps: MAX_SLIPPAGE_BPS });
            spent += add;
            st.adds += 1;
          }
        }
        continue;
      }

      // Flat: wait out the cool-down, then enter on a ride or a pullback.
      if (n < st.coolUntil) continue;
      const trendOk = r240 > TREND_240;
      const ride = trendOk && r60 > RIDE_60;
      const pull = trendOk && hi30 > 0 && c / hi30 - 1 <= -DIP_30 && r15 < 0;
      if (ride || pull) {
        let size = (state.equity * BigInt(Math.round(ENTRY_SIZE * 10000))) / 10000n;
        const room = state.weightRoom(s);
        if (size > room) size = room;
        const cashLeft = cash - spent;
        if (size > cashLeft) size = cashLeft;
        if (size >= MICRO) {
          orders.push({ side: "buy", symbol: s, notional_quote_units: size, max_slippage_bps: MAX_SLIPPAGE_BPS });
          spent += size;
          st.peak = c;
          st.tookPartial = false;
          st.adds = 0;
        }
      }
    }
    return orders;
  },
});
