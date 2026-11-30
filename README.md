# LadderHarvest24 — BTC scalp race bot

[![make.fun](https://make.fun/badge/btc-race-24h-20261130-0200.svg)](https://make.fun/bounty/btc-race-24h-20261130-0200)
[![rank](https://make.fun/badge/btc-race-24h-20261130-0200/AhmadTurki182/btc-race-24h-20261130/rank.svg)](https://make.fun/bounty/btc-race-24h-20261130-0200)
[![reward](https://make.fun/badge/btc-race-24h-20261130-0200/AhmadTurki182/btc-race-24h-20261130/reward.svg)](https://make.fun/bounty/btc-race-24h-20261130-0200)

Entry for [Race a BTC trading bot live for 24 hours](https://make.fun/bounty/btc-race-24h-20261130-0200) — a long-only cbBTC scalper for the `agent-fun/bars-replay/v1` protocol, adapted from the 4-hour LadderHarvest bot and rescaled for the 1,440-bar race window.

## Strategy

1. **Accumulate** — the first 10 bars buy one $100 slice per bar until $1,000 is
   invested. Small slices keep price impact near 1.5 bps (a single $1,000 order
   would pay ~15 bps), and the slices are the trades the race counts.
2. **Harvest grid** — after accumulating, it keeps a $300 core and trades the
   rest on a 15 bps grid around the last trade price: buy a slice on a 15 bps
   dip, sell one on a 15 bps bounce. One-minute cbBTC bars are close to a
   random walk with 6.84 bps/bar noise and real volatility clustering, so the
   grid only fires when the market actually moves instead of churning flat
   stretches (354 of the dev window's 1,440 bars are flat).
3. **Drawdown stop** — a 12% peak-to-trough drawdown sells everything (the
   guardrail is 25%).
4. **Race mode only** — from bar 1,380 it distributes one $100 slice per bar,
   and at bar 1,435 it sweeps whatever is left, locking in the grid's gains
   before the final flatten. The mode is picked from `hello.first_close_ms`:
   the dev window is the frozen 24 hours ending at the opening, the race
   window starts 15 minutes after the deadline.

Local dev-window grade (kit `grade-local --driver process`): **net PnL
+$1.50, 94 trades, max drawdown 1.94%** — passes the dev gate (PnL > $0).
Race-mode end-to-end on the dev window (forced race mode): **net PnL
+$8.56, 96 trades, max drawdown 1.94%, 0 rejected** — clears the race
guardrails (≥1 trade, maxDD ≤ 25%).

## Run

```sh
node main.ts   # speaks agent-fun/bars-replay/v1 on stdin/stdout (Node 22)
```

Only the Node standard library plus the vendored `vendor/makefun-bars.ts`
(the kit's SDK shim, byte-identical) is used. No network, no wall clock, no
environment, no randomness — two runs on the same data produce the same
orders.
