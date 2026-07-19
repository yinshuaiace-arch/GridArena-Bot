import { readFile } from 'node:fs/promises';

export class FileMarket {
  constructor(path) { this.path = path; }

  async currentMarket() {
    const market = JSON.parse(await readFile(this.path, 'utf8'));
    const now = Date.now();
    return {
      ...market,
      timestamp: now,
      closeTimestamp: now + market.secondsToClose * 1000
    };
  }
}
