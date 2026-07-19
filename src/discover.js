import { loadConfig } from './config.js';

const config = loadConfig();
const required = ['RPC_URL', 'ARENA_CONTRACT'];
const missing = required.filter(name => !process.env[name]);

if (missing.length) {
  console.error(`Discovery needs: ${missing.join(', ')}`);
  console.error('Obtain them from the successful GridArena transaction in the wallet activity/explorer.');
  process.exitCode = 2;
} else {
  console.log(JSON.stringify({ rpcUrl: config.rpcUrl, arenaContract: config.arenaContract, status: 'ready_for_transaction_decode' }, null, 2));
}
