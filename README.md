# GridArena Auto Executor

Local, fail-closed automation for GridArena on Robinhood Testnet.

## Safety defaults

- Starts in `paper` mode.
- Allows one open position at a time.
- Deduplicates by round ID.
- Enforces daily stake, daily loss and loss-streak limits.
- Live execution remains code-locked until the real contract ABI is decoded and verified.
- Never use a wallet that holds real assets or reuses its key on another network.

## Setup

```bash
npm install
cp .env.example .env
npm run check
RUN_ONCE=true MARKET_FILE=./examples/market.json npm start
```

Node does not load `.env` automatically. Export the variables with your preferred local secret manager or run Node with `--env-file=.env`.

The sample market requires two polling ticks before the stability rule has enough history. For a quick local smoke run, lower `POLL_INTERVAL_MS` and run continuously for several seconds.

## Required discovery

Open the successful `9.99 USDG` transaction in Binance Wallet and record:

1. Transaction hash
2. Robinhood Testnet RPC URL and chain ID
3. Destination Arena contract
4. USDG token contract and decimals
5. Decoded open-position function and arguments
6. Position-opened and settlement event topics
7. Claim-reward function and argument

Then configure `RPC_URL`, `ARENA_CONTRACT`, and `USDG_CONTRACT`. Replace the provisional ABI in `src/adapters/viem-executor.js`, add transaction simulation and tests, and only then remove the live-mode lock.

## Expected market adapter payload

The configured market endpoint must return:

```json
{
  "asset": "nvda",
  "roundId": "unique-round-id",
  "price": 202.06,
  "multiplier": 1.54,
  "secondsToClose": 90,
  "closeTimestamp": 1784440000000,
  "timestamp": 1784439910000,
  "gridWidth": 0.5
}
```

## Verified Robinhood Testnet integration

- Chain ID: `46630`
- RPC: `https://rpc.testnet.chain.robinhood.com`
- NVDA Arena: `0x03DD61cdeF772cC21579f0921D86538A6f3c383a`
- BTC Arena: `0xCb8169Ed2B7EAeaE9FB2c0655f8181056fd0609b`
- USDG: `0x915Ef7c9F9f80a69e3BE47A38EE0Bb47607103ec` (6 decimals)
- Prepare open: `POST /api/v1/position/prepare`
- Prepare claim: `POST /api/v1/position/prepare-claim-all`

The bot obtains the live price from GridArena OHLCV, reads the current column and curve from the Arena contract, reads pool weights over the GridArena WebSocket, and asks the official API to build calldata. It simulates every prepared transaction before signing.

The integration has been checked against the successful reference transactions:

- Open: `0xbb5083e8dc03458b03fe067ad9a7906148e9e52629e7cd45749fa8412624c234`
- Claim: `0xe196d18ef9be7c4cf1cc6ba9971dc8f507f194a0f2aa80e5db4ed406d241401f`

## Enabling live mode

Use a dedicated Robinhood Testnet-only private key:

```bash
MODE=live MARKET_FILE= PRIVATE_KEY=0x... npm start
```

Do not reuse a wallet key that is valid on a network containing real assets. Start with the default `9.99 USDG`, one-open-position limit and daily loss limits unchanged.

For unattended macOS operation, make `scripts/run.sh` executable, replace `REPLACE_WITH_PROJECT_PATH` in `deploy/com.gridarena.bot.plist.example`, copy the plist to `~/Library/LaunchAgents/com.gridarena.bot.plist`, and load it with `launchctl`. The process restarts automatically and writes logs under `data/`.

To monitor BTC in a second terminal while NVDA is running, use `./scripts/run-btc.sh`. It reuses the wallet and common settings in `.env`, selects the BTC Arena contract, and stores state in `data/state-btc.json`. The BTC profile uses a volatility-contraction filter: five samples must remain within a $15 one-minute range and the price must stay outside the outer 15% of its cell. A terminal-price probability model and market-regime filter then require at least 5% expected edge after recalculating the multiplier for the final order size.

The NVDA launcher applies the leaderboard-derived closed-market profile: it evaluates the current round plus three future five-minute rounds, accepts entries 2-20 minutes before settlement, permits at most two wallet-wide open positions, and stops after three consecutive losses. BTC remains current-round only and permits two wallet-wide open positions when both pass independent expected-value and exposure checks.

Both PM2 profiles use approximately one-third Kelly sizing and allow a high-edge order to use up to 20% of available bankroll. There is no separate absolute order ceiling or daily turnover cap, supporting leaderboard volume when positive-edge opportunities persist. Same-range exposure is limited to 30%. A 30% wallet-wide daily net loss triggers one two-hour cooldown, then trading resumes the same day even if net PnL remains below that threshold. NVDA pauses after three consecutive losses; BTC pauses after two. All cooldowns persist across restarts and last no more than two hours.

The daily loss circuit breaker uses wallet-wide realized net PnL across BTC and NVDA. Profits from one asset offset losses from the other, so a wallet that gains `967.89 USDG` and then loses `340.07 USDG` remains approximately `627.82 USDG` positive and continues trading. Asset-specific consecutive-loss cooldowns still apply independently.

The NVDA launcher keeps its existing closed-session strategy and switches to a dedicated NYSE regular-session profile on trading days. The open-session profile skips 09:30-09:45, uses half-sized positions with a higher expected-edge requirement from 09:45-10:30, trades the core 10:30-15:30 window normally, then returns to half size with a higher edge requirement from 15:30-16:00. NYSE holidays are treated as closed sessions. Both profiles exclude the outer 10% on either side of a price cell, apply expected-value and Kelly sizing, and filter excessively volatile regimes or trends moving away from the selected cell.

The open-session profile is driven by 5-minute OHLCV data rather than the closed-session cell-survival forecast. It combines a volume-confirmed opening-range breakout/breakdown, VWAP pullbacks, EMA trend continuation, and low-volume VWAP mean reversion. Each signal projects a settlement price, selects that target grid row, estimates a signal-specific probability, and must independently pass the open-session `1.20x` multiplier and `0.12` expected-edge floors. Open-session Kelly is `0.25` with a `15%` bankroll cap; closed-session parameters remain unchanged.

For 24/7 Windows or Linux VPS operation with both markets, install PM2 and start the included process file:

```bash
npm install -g pm2
pm2 start ecosystem.config.cjs
pm2 save
pm2 status
pm2 logs
```

After changing the process file, reload its environment explicitly so PM2 does not retain stale risk settings:

```bash
pm2 restart ecosystem.config.cjs --update-env
pm2 save
```

Configure PM2 startup using `pm2 startup` on Linux. On Windows Server, install `pm2-windows-startup`, run `pm2-startup install`, and then run `pm2 save`. PM2 restarts either bot after an unexpected exit; the VPS itself must remain powered on and connected.
