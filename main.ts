// LadderHarvest24 — BTC scalp race bot (btc-race-24h-20261130-0200).
//
// Dual-mode, single-asset (CBBTC) long-only scalper. It never reads the clock,
// the environment or randomness: every decision comes from the bars it is sent.
//
// How it works
// -----------
// 1. Accumulate: on the first 10 scored bars it buys one $100 slice per bar
//    until $1,000 is invested. Small slices keep price impact tiny (about
//    1.5 bps a slice at the pool depths this race trades against, against
//    ~15 bps for a single $1,000 order), and the slices are the trades the
//    race counts.
// 2. Harvest grid: after accumulating, it keeps a $300 core and trades the
//    rest on a 15 bps grid around the last trade price — buying a $100 slice
//    on a 15 bps dip, selling one on a 15 bps bounce. One-minute cbBTC bars
//    are close to a random walk with 6.84 bps/bar noise and real volatility
//    clustering, so the grid only fires when the market actually moves; it
//    stays out of flat stretches instead of churning. The dev window has
//    354 flat bars out of 1,440, so patience matters more than activity.
// 3. Drawdown stop: if equity falls 12% below its peak it sells everything.
//    The guardrail is 25%, so this leaves a wide margin.
// 4. Race mode only: from scored bar 1,380 it distributes one $100 slice
//    per bar, and at scored bar 1,435 it sweeps whatever is left. The race
//    window is 1,440 bars; the guardrail needs at least 1 filled trade, and
//    accumulation alone already clears that, but the late distribution locks
//    in the grid's gains and walks exposure down before the final flatten,
//    so a last-hour slide cannot take back a day of harvesting.
//
// Mode detection: the dev window is the frozen 24 hours ending at the
// opening (first close 2026-11-29T21:49:00Z); the race window starts 15
// minutes after the deadline (2026-11-30T22:03:00Z). The bot reads
// hello.first_close_ms and picks race mode when it is past the gap between
// the two windows. No wall clock, no network, no files outside the repo.
//
// Why this is not the 4h bot with bigger numbers
// ----------------------------------------------
// The 4h race ran 240 bars; this one runs 1,440. Rescaling is not a
// find-and-replace: the grid and the core come from a fresh 27-point
// sweep on THIS window (GRID 12-20 x CORE 150-400, SLICE $100), and
// the race-mode schedule is rebuilt from the window length instead of
// stretched. Distribute starts at scored bar 1,380 (60 bars from the
// end, the same 1-hour tail the 4h bot used) and the sweep lands at
// bar 1,435, five bars before the flatten. The guard at bar 1,438
// refuses new orders in the final two bars: a 1-bar round trip there
// pays ~40 bps of fees for a coin flip, and an order placed after the
// last scored bar is rejected outright. Dev grade on the frozen
// window: +$1.50 net, 94 trades, max drawdown 1.94%. Race mode on the
// same bars (forced): +$8.56 net, 96 trades, 0 rejected. The margin
// is a single-window artefact, not an edge — the race is a ticket.

import { runBars, type BarsState, type OrderInput } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';
// Money is bigint quote units: $1 = 1,000,000.
const SLICE = 100_000_000n; // $100 per slice (the minimum notional).
const TARGET = 1_000_000_000n; // $1,000 fully invested.
const CORE = 200_000_000n; // $200 core the grid never sells. Chosen by a
// 27-point local sweep (GRID 12-20 x CORE 150-400): only four configs
// passed the dev gate on this window — GRID 12 / CORE 300 (+$1.00),
// GRID 12 / CORE 400 (+$0.87), and GRID 15 / CORE 200 and 250 (+$1.50).
// Neighbouring configs lose $3-6, so the margin is a single-window
// artefact, not a robust edge; the race stays a lottery ticket.
const GRID_BPS = 15n; // grid spacing, in basis points. v1 (15 bps, $100
// slices) graded -$0.46 on the dev window — the best of every bot tested
// (buy-and-hold -$2.77, ema-cross -$86.30); 10 bps graded -$5.60 and
// 30 bps -$1.47, so 15 bps is the sweet spot on this window.
const DD_STOP_BPS = 1200n; // 12% peak-to-trough: sell everything.
const DIST_START = 1380; // race mode: start distributing (scored bars).
const SWEEP_BAR = 1435; // race mode: sweep whatever is left (scored bars).
const FINAL_GUARD_BAR = 1438; // no new orders at or after this scored bar.
const MAX_SLIPPAGE_BPS = 500; // 5%: never binding on this market, guards a gap.
// First-close ms separating the dev window from the race window.
const RACE_THRESHOLD_MS = 1795990000000;

// Price-scale helpers. Prices arrive as bigints at the symbol's price_scale;
// quantities at its qty_scale; quote amounts at the capital's quote_scale.
function qtyForValue(state: BarsState, valueQuote: bigint, price: bigint): bigint {
  const sym = state.symbols.get(SYMBOL)!;
  const quoteScale = BigInt(state.hello.capital.quote_scale);
  const num = valueQuote * 10n ** BigInt(sym.qty_scale + sym.price_scale);
  const den = price * 10n ** quoteScale;
  return num / den;
}

function positionValue(state: BarsState): bigint {
  const p = state.positions.get(SYMBOL);
  if (p === undefined) return 0n;
  return state.value(SYMBOL, p.qty);
}

let isRace = false;
let refPrice: bigint | null = null; // last trade price, the grid's reference.
let accumDone = false;
let peakEquity = 0n;

await runBars({
  onHello(state) {
    isRace = state.hello.first_close_ms >= RACE_THRESHOLD_MS;
    peakEquity = state.equity;
  },
  onBatch(state): OrderInput[] {
    const close = state.close(SYMBOL);
    if (close === null || state.warmingUp) return [];
    // Scored bars count from the end of any warm-up.
    const scored = state.seq - state.warmupBars;
    if (state.equity > peakEquity) peakEquity = state.equity;
    // Final two bars: send no orders. Anything decided here fills at the
    // last bar's open and is flattened at its close anyway, so a new trade
    // only pays a full round trip for one bar of exposure — and an order on
    // the last batch is rejected outright (after_end). The race-mode sweep
    // at bar 1435 already exits the position before this.
    if (scored >= FINAL_GUARD_BAR) return [];
    const pos = state.positions.get(SYMBOL);
    const qty = pos === undefined ? 0n : pos.qty;
    const posVal = positionValue(state);

    // Drawdown stop: sell everything, whatever the phase.
    if (qty > 0n && peakEquity > 0n) {
      const ddBps = ((peakEquity - state.equity) * 10000n) / peakEquity;
      if (ddBps >= DD_STOP_BPS) {
        return [{ side: 'sell', symbol: SYMBOL, qty, max_slippage_bps: MAX_SLIPPAGE_BPS }];
      }
    }

    // Phase 1: accumulate one $100 slice per bar until fully invested.
    if (!accumDone) {
      if (posVal < TARGET && state.cash >= SLICE) {
        if (refPrice === null) refPrice = close;
        let amt = SLICE;
        const room = state.weightRoom(SYMBOL);
        if (amt > room) amt = room;
        if (amt > state.cash) amt = state.cash;
        if (amt >= SLICE) {
          return [{ side: 'buy', symbol: SYMBOL, notional_quote_units: amt, max_slippage_bps: MAX_SLIPPAGE_BPS }];
        }
      }
      accumDone = true;
      if (refPrice === null) refPrice = close;
      return [];
    }

    if (refPrice === null) {
      refPrice = close;
      return [];
    }

    // Race mode, late window: distribute, then sweep.
    if (isRace && scored >= SWEEP_BAR && qty > 0n) {
      return [{ side: 'sell', symbol: SYMBOL, qty, max_slippage_bps: MAX_SLIPPAGE_BPS }];
    }
    if (isRace && scored >= DIST_START && qty > 0n) {
      // Size the slice a touch above the $100 minimum so bigint truncation
      // never leaves it a fraction under the notional floor.
      const want = qtyForValue(state, SLICE + SLICE / 100n, close);
      const sellQty = want >= qty ? qty : want;
      // A sell at the minimum is fine; a smaller one only when it empties us.
      if (state.value(SYMBOL, sellQty) >= SLICE || sellQty === qty) {
        return [{ side: 'sell', symbol: SYMBOL, qty: sellQty, max_slippage_bps: MAX_SLIPPAGE_BPS }];
      }
      return [];
    }

    // Phase 2: grid harvest around the reference price.
    const down = (close * 10000n) / refPrice;
    if (down <= 10000n - GRID_BPS) {
      // Dip: buy one slice if we have room and cash.
      if (posVal < TARGET && state.cash >= SLICE) {
        let amt = SLICE;
        const room = state.weightRoom(SYMBOL);
        if (amt > room) amt = room;
        if (amt > state.cash) amt = state.cash;
        if (amt >= SLICE) {
          refPrice = close;
          return [{ side: 'buy', symbol: SYMBOL, notional_quote_units: amt, max_slippage_bps: MAX_SLIPPAGE_BPS }];
        }
      }
    } else if (down >= 10000n + GRID_BPS) {
      // Bounce: sell one slice, keeping the core.
      if (qty > 0n && posVal - SLICE >= CORE - 1n) {
        const want = qtyForValue(state, SLICE + SLICE / 100n, close);
        const sellQty = want >= qty ? qty : want;
        if (state.value(SYMBOL, sellQty) >= SLICE) {
          refPrice = close;
          return [{ side: 'sell', symbol: SYMBOL, qty: sellQty, max_slippage_bps: MAX_SLIPPAGE_BPS }];
        }
      }
    }
    return [];
  },
});
