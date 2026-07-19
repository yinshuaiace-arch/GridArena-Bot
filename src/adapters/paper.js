export class PaperExecutor {
  constructor(config = {}) { this.bankroll = config.paperBankroll || 1000; }

  async availableBalance() { return this.bankroll; }

  async open(order) {
    return { id: `paper:${order.roundId}`, txHash: null, submittedAmount: order.amount };
  }

  async claim(position) {
    return { claimed: true, txHash: `paper-claim:${position.roundId}` };
  }
}
