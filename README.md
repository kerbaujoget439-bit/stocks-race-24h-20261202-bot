# Stocks Race 24h Bot

[![make.fun](https://make.fun/badge/stocks-race-24h-20261202-0400.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400)
[![make.fun rank](https://make.fun/badge/stocks-race-24h-20261202-0400/kerbaujoget439-bit/stocks-race-24h-20261202-bot/rank.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400)
[![make.fun reward](https://make.fun/badge/stocks-race-24h-20261202-0400/kerbaujoget439-bit/stocks-race-24h-20261202-bot/reward.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400)

A trading bot for the [make.fun](https://make.fun/bounty/stocks-race-24h-20261202-0400)
competition **stocks-race-24h-20261202-0400** — "Race a tokenized stock trading
bot live for 24 hours". It trades NVDAX, QQQX, SPYX and TSLAX (tokenized US
stocks/ETFs on Solana) on 1-minute bars with $1,000 of paper USDC, long only,
speaking protocol `agent-fun/bars-replay/v1`.

## Strategy

Trend-pullback, tuned on the kit's frozen dev window and kept deliberately
robust (few parameters, no overfitting to single bars):

- Only trade **with** the slow trend: a symbol is tradeable when its trailing
  240-minute return beats +0.2%. Fast 1-minute systems all bled fees on the
  dev window, so the bot waits for the multi-hour trend.
- Two entries inside an uptrend: a **trend ride** (trailing 60-min return
  above +1.0%, far above the ~42 bps round-trip cost) and a **pullback**
  (price 0.6%+ below its 30-min high while the last 15 minutes fall).
- Exits: take-profit +2.5% on cost, a 1.5% trailing stop from the peak since
  entry, or the 60-min return turning below −0.6%. Half the position is sold
  at +1.0% to bank a winner early.
- Pyramiding: up to two 15%-of-equity adds on renewed strength, capped at
  45% of equity per symbol. Fresh entries are 30% of equity, with a 10-bar
  cool-down per symbol after an exit.

## Local dev grade

```sh
node <kit>/cli/makefun.mjs grade-local --kit <kit> --bot . --driver process
```

Dev-window result (grade-local, process driver): **net PnL +$6.19 USDC,
22 trades, max drawdown 1.17%** — passes the dev gate (PnL > 0) and the
minimum bar (≥ 20 trades, ≤ 25% drawdown). Determinism verified: two
grade-local runs produce identical action logs.

## Files

- `main.ts` — the bot (Node 22, erasable TypeScript, stdlib + vendored SDK)
- `vendor/makefun-bars.ts` — the kit's SDK shim, copied byte-for-byte
- `.makefun/owner.json` — claim file naming the entrant's wallet
- `LICENSE` — MIT
