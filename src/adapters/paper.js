export class PaperExecutor {
  async open(order) {
    return { id: `paper:${order.roundId}`, txHash: null, submittedAmount: order.amount };
  }

  async claim(position) {
    return { claimed: true, txHash: `paper-claim:${position.roundId}` };
  }
}
