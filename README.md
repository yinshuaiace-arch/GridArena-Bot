# GridArena Auto Executor

Robinhood Testnet 上的 GridArena 自动下单机器人。默认 `paper`；实盘用 PM2 跑 NVDA / BTC 两个进程。

## 目录结构

```
src/
  index.js                 # 入口
  config.js / state.js / risk.js / edge-report.js
  adapters/                # 行情、执行器、API
  strategies/
    index.js               # 路由：按资产/时段分发
    shared.js              # 闭市路径共用工具
    btc-vol-contraction.js # BTC 主策略
    btc-settlement-lock.js # BTC 副策略（结算前锁定）
    nvda-rth-lock.js       # NVDA 开市
    nvda-closed.js         # NVDA 闭市（cell survival）
test/strategies/           # 与策略文件一一对应
ecosystem.config.cjs       # PM2：gridarena-nvda / gridarena-btc
```

## 四套策略

| 模块 | Profile | 开关 | 说明 |
|------|---------|------|------|
| `btc-vol-contraction.js` | `vol_contraction_v2` | `BTC_STRATEGY=vol_contraction_v2` | 波动收缩后入场（约 240–480s） |
| `btc-settlement-lock.js` | `btc_settlement_lock` | `BTC_SETTLEMENT_LOCK_ENABLED`（**默认关**） | 结算前锁定；证据不足，保持关闭 |
| `nvda-rth-lock.js` | `nvda_rth_lock` | `NVDA_RTH_LOCK_ENABLED`（**默认关**） | 开市锁定；证据不足，保持关闭 |
| `nvda-closed.js` | `cell_survival` | `NVDA_SESSION_STRATEGY` | 闭市 cell-survival |

线上默认只跑：**BTC 主策略 + NVDA 闭市**。两套 lock 与 dry-run 均应保持 `false`。

## 快速开始

```bash
npm install
cp .env.example .env
# 填 PRIVATE_KEY 等；Node 需 --env-file=.env 或由 PM2 注入
npm run check
```

Paper 冒烟：

```bash
RUN_ONCE=true MARKET_FILE=./examples/market.json node --env-file=.env src/index.js
```

Live（专用测试网私钥，勿用主网有资产钱包）：

```bash
MODE=live MARKET_FILE= PRIVATE_KEY=0x... node --env-file=.env src/index.js
```

双市场常驻：

```bash
pm2 start ecosystem.config.cjs
pm2 restart ecosystem.config.cjs --update-env   # 改环境变量后必须带 --update-env
pm2 logs
```

单资产脚本也可用：`./scripts/run.sh`（NVDA）、`./scripts/run-btc.sh`（BTC）。

## 合约与链路

| 项 | 值 |
|----|-----|
| Chain ID | `46630` |
| RPC | `https://rpc.testnet.chain.robinhood.com` |
| NVDA Arena | `0x03DD61cdeF772cC21579f0921D86538A6f3c383a` |
| BTC Arena | `0xCb8169Ed2B7EAeaE9FB2c0655f8181056fd0609b` |
| USDG | `0x915Ef7c9F9f80a69e3BE47A38EE0Bb47607103ec`（6 decimals） |

行情来自 GridArena OHLCV + WebSocket 权重；下单前走官方 `prepare` / `prepare-claim-all`，签名前模拟。

## 风控要点

- 按 roundId 去重；仓位/日亏损/连亏冷却可配置，冷却落盘可重启恢复。
- 共享钱包日亏熔断看「非隔离策略」净盈亏；`nvda_rth_lock` / `btc_settlement_lock` 有各自日亏与连亏。
- 细则以 `.env.example` 与 `ecosystem.config.cjs` 为准。
