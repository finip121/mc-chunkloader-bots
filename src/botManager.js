const { BotWorker } = require('./botWorker');

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

class BotManager {
  /**
   * Coordinates multiple BotWorker instances with staggered startup and unified status reporting.
   */
  constructor(config) {
    this.staggerDelayMs = config.staggerDelayMs;
    this.workers = config.bots.map((botCfg) => new BotWorker(botCfg));
    this.stopping = false;
  }

  async startAll() {
    this.stopping = false;
    for (let i = 0; i < this.workers.length; i += 1) {
      if (this.stopping) {
        break;
      }
      this.workers[i].start();
      if (i < this.workers.length - 1 && this.staggerDelayMs > 0) {
        await sleep(this.staggerDelayMs);
      }
    }
  }

  stopAll() {
    this.stopping = true;
    for (const worker of this.workers) {
      worker.stop();
    }
  }

  getSummary() {
    const bots = this.workers.map((worker) => worker.getStatus());
    const online = bots.filter((bot) => bot.status === 'online').length;
    return {
      total: bots.length,
      online,
      bots,
    };
  }
}

module.exports = {
  BotManager,
};
