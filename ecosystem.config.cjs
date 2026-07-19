module.exports = {
  apps: [
    {
      name: 'gridarena-nvda',
      script: 'src/index.js',
      node_args: '--env-file=.env',
      autorestart: true,
      restart_delay: 5000,
      max_restarts: 20,
      env: {
        ASSET: 'nvda',
        ARENA_CONTRACT: '0x03DD61cdeF772cC21579f0921D86538A6f3c383a',
        STATE_FILE: './data/state.json',
        LOOKAHEAD_ROUNDS: '3',
        ENTRY_MIN_SECONDS: '120',
        ENTRY_MAX_SECONDS: '1200',
        REQUIRE_MARKET_CLOSED: 'true',
        MIN_MULTIPLIER: '1.12',
        MIN_CELL_EDGE_FRACTION: '0.10',
        MULTIPLIER_EDGE_PENALTY: '0.08',
        MULTIPLIER_VOLATILITY_PENALTY: '0.05',
        MAX_SAME_RANGE_EXPOSURE_USDG: '29.97',
        MAX_OPEN_POSITIONS: '3',
        MAX_CONSECUTIVE_LOSSES: '5',
        LOSS_STREAK_COOLDOWN_SECONDS: '7200',
        MAX_DAILY_STAKE_USDG: '0',
        MAX_DAILY_LOSS_USDG: '300'
      }
    },
    {
      name: 'gridarena-btc',
      script: 'src/index.js',
      node_args: '--env-file=.env',
      autorestart: true,
      restart_delay: 5000,
      max_restarts: 20,
      env: {
        ASSET: 'btc',
        ARENA_CONTRACT: '0xCb8169Ed2B7EAeaE9FB2c0655f8181056fd0609b',
        STATE_FILE: './data/state-btc.json',
        MAX_PRICE_CHANGE: '20',
        REQUIRE_MARKET_CLOSED: 'false',
        MIN_CELL_EDGE_FRACTION: '0',
        MAX_SAME_RANGE_EXPOSURE_USDG: '19.98',
        LOOKAHEAD_ROUNDS: '0',
        MAX_OPEN_POSITIONS: '2',
        MAX_CONSECUTIVE_LOSSES: '4',
        LOSS_STREAK_COOLDOWN_SECONDS: '7200',
        MAX_DAILY_STAKE_USDG: '0',
        MAX_DAILY_LOSS_USDG: '300'
      }
    }
  ]
};
