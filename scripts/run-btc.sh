#!/bin/sh
set -eu

cd "$(dirname "$0")/.."

# Load shared wallet/API settings from .env, then apply BTC-specific settings.
export ASSET=btc
export ARENA_CONTRACT=0xCb8169Ed2B7EAeaE9FB2c0655f8181056fd0609b
export STATE_FILE="${BTC_STATE_FILE:-./data/state-btc.json}"
export MAX_PRICE_CHANGE="${BTC_MAX_PRICE_CHANGE:-20}"

exec node --env-file=.env src/index.js
