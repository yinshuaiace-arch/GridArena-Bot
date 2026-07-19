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

Do not reuse a wallet key that is valid on a network containing real assets. Test new sizing and risk settings in paper mode before enabling live execution.

For unattended macOS operation, make `scripts/run.sh` executable, replace `REPLACE_WITH_PROJECT_PATH` in `deploy/com.gridarena.bot.plist.example`, copy the plist to `~/Library/LaunchAgents/com.gridarena.bot.plist`, and load it with `launchctl`. The process restarts automatically and writes logs under `data/`.

To monitor BTC in a second terminal while NVDA is running, use `./scripts/run-btc.sh`. It reuses the wallet and common settings in `.env`, selects the BTC Arena contract, stores state in `data/state-btc.json`, and defaults BTC's one-minute stability threshold to $20. Override that threshold with `BTC_MAX_PRICE_CHANGE` if needed.

The NVDA launcher applies the leaderboard-derived closed-market profile: it evaluates the current round plus three future five-minute rounds, accepts entries 2-20 minutes before settlement, permits at most two wallet-wide open positions, and stops after three consecutive losses. BTC remains current-round only with a single wallet-wide open position because the high-win-rate leaderboard sample for BTC is too small.

`MAX_DAILY_STAKE_USDG=0` disables the daily stake cap. A loss-streak pause lasts two hours, persists across restarts, and then resets automatically.

The NVDA launcher only trades outside the weekday 09:30-16:00 New York regular session. It excludes the outer 10% on either side of a price cell, starts the multiplier floor at `1.12x`, and adds up to `0.08x` for edge risk plus `0.05x` for observed volatility.

## Dynamic position sizing

PM2 live processes size each order from the wallet's currently available USDG balance. The defaults are:

- Both assets evaluate five order amounts from 3% to 30% of bankroll.
- The 30% value is a candidate ceiling, not an instruction to always select the largest order.
- 5% of the available balance is always reserved.
- Same-range exposure is capped at 30% of bankroll, so the configured candidate ceiling remains reachable.
- Daily loss budgets are 15% for NVDA and 5% for BTC, a combined maximum of 20% of bankroll.

Bankroll is calculated as available USDG plus stake currently locked in open positions. The live candidate floor is `MIN_TRADE_BALANCE_FRACTION=0.03` and the ceiling is `MAX_TRADE_BALANCE_FRACTION=0.30`. Available balance after the 5% reserve can further lower the candidate ceiling; if it cannot fund the 3% bankroll floor, the order is skipped. Set both fraction values to `0` to return to the legacy fixed or single-percentage sizing settings. `risk_snapshot` log entries show the live balance, bankroll, candidate amounts, daily loss limit, and same-range exposure limit.

The live market quote is always calculated with that exact dynamic order amount. The bot rejects a signal if the quoted amount and submitted amount differ. Candidate rounds are ranked by probability-adjusted expected return:

```text
score = estimated hit probability * actual payout multiplier - 1
```

Hit probability uses observed price-change variance scaled to the remaining settlement horizon, with a configurable volatility floor. NVDA requires at least 60% estimated hit probability and 10% expected return. BTC uses stricter defaults of 70% hit probability, 15% expected return, a 1.45x payout floor, and excludes the outer 10% of each price cell. These are filters, not guarantees; review live results before increasing risk.

For every eligible bankroll, the live process quotes five amounts between the 3% floor and 30% ceiling. It also evaluates the current price row plus one row above and below across all configured settlement rounds. The submitted candidate maximizes expected dollar profit while remaining inside the existing position, same-range, daily-loss, and balance-reserve limits. Dynamic same-range exposure is floored at the 3% candidate minimum so a valid minimum order is not blocked solely by percentage rounding. A round is still processed at most once.

Settled positions persist the model probability and whether the GridArena position actually hit its cell. Future estimates are calibrated against outcomes in the same probability neighborhood using a Bayesian prior with strength 20, so early samples cannot abruptly override the model. Skip logs include candidate counts and a breakdown of rejection reasons for later tuning.

For 24/7 Windows or Linux VPS operation with both markets, install PM2 and start the included process file:

```bash
npm install -g pm2
pm2 start ecosystem.config.cjs
pm2 save
pm2 status
pm2 logs
```

Configure PM2 startup using `pm2 startup` on Linux. On Windows Server, install `pm2-windows-startup`, run `pm2-startup install`, and then run `pm2 save`. PM2 restarts either bot after an unexpected exit; the VPS itself must remain powered on and connected.
