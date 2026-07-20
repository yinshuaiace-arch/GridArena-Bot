import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

const emptyState = () => ({
  day: new Date().toISOString().slice(0, 10),
  dailyStake: 0,
  dailyPnl: 0,
  consecutiveLosses: 0,
  lossStreakBlockedUntil: 0,
  recoveryMode: false,
  rangeLosses: {},
  dailyLossBlockedUntil: 0,
  dailyLossTriggeredDay: '',
  remoteOpenPositions: 0,
  processedRounds: {},
  positions: []
});

export class StateStore {
  constructor(path) { this.path = path; }

  async load() {
    let state;
    try { state = JSON.parse(await readFile(this.path, 'utf8')); }
    catch (error) {
      if (error.code !== 'ENOENT') throw error;
      state = emptyState();
    }
    const today = new Date().toISOString().slice(0, 10);
    state.lossStreakBlockedUntil ||= 0;
    state.recoveryMode ||= false;
    state.rangeLosses ||= {};
    state.dailyLossBlockedUntil ||= 0;
    state.dailyLossTriggeredDay ||= '';
    if (state.day !== today) {
      state.day = today;
      state.dailyStake = 0;
      state.dailyPnl = 0;
      state.consecutiveLosses = 0;
      state.dailyLossBlockedUntil = 0;
      state.dailyLossTriggeredDay = '';
    }
    return state;
  }

  async save(state) {
    await mkdir(dirname(this.path), { recursive: true });
    const temp = `${this.path}.tmp`;
    await writeFile(temp, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
    await rename(temp, this.path);
  }
}
