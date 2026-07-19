import {
  createPublicClient, createWalletClient, erc20Abi, formatUnits, http, maxUint256, parseUnits
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { GridArenaClient } from './gridarena-client.js';

export class ViemExecutor {
  constructor(config) {
    this.config = config;
    this.account = privateKeyToAccount(config.privateKey);
    this.publicClient = createPublicClient({ transport: http(config.rpcUrl) });
    this.walletClient = createWalletClient({ account: this.account, transport: http(config.rpcUrl) });
    this.api = new GridArenaClient(config);
  }

  async ensureAllowance(spender, amount) {
    const allowance = await this.publicClient.readContract({
      address: this.config.usdgContract, abi: erc20Abi, functionName: 'allowance',
      args: [this.account.address, spender]
    });
    if (allowance >= amount) return;
    const hash = await this.walletClient.writeContract({
      address: this.config.usdgContract, abi: erc20Abi, functionName: 'approve', args: [spender, maxUint256]
    });
    await this.publicClient.waitForTransactionReceipt({ hash, confirmations: 1 });
  }

  async sendPrepared(prepared) {
    const request = {
      account: this.account, to: prepared.to || prepared.to_address,
      data: prepared.data, value: BigInt(prepared.value || 0)
    };
    await this.publicClient.call(request);
    const hash = await this.walletClient.sendTransaction(request);
    const receipt = await this.publicClient.waitForTransactionReceipt({ hash, confirmations: 1 });
    if (receipt.status !== 'success') throw new Error(`Transaction reverted: ${hash}`);
    return hash;
  }

  async open(order) {
    const prepared = await this.api.prepareOpen(order);
    const amount = parseUnits(order.amount.toFixed(6), 6);
    await this.ensureAllowance(prepared.to, amount);
    const txHash = await this.sendPrepared(prepared);
    return { id: prepared.trackingUuids?.[0], txHash, submittedAmount: order.amount };
  }

  async claimAll(asset) {
    const prepared = await this.api.prepareClaimAll(this.account.address, asset);
    if (!prepared.claimable_ids?.length) return { claimed: false, ids: [] };
    const txHash = await this.sendPrepared({ to_address: prepared.to_address, data: prepared.data, value: 0 });
    return { claimed: true, ids: prepared.claimable_ids, txHash };
  }

  async positions(status = '') { return this.api.positions(this.account.address, status); }

  async availableBalance() {
    const balance = await this.publicClient.readContract({
      address: this.config.usdgContract, abi: erc20Abi, functionName: 'balanceOf', args: [this.account.address]
    });
    return Number(formatUnits(balance, 6));
  }
}
