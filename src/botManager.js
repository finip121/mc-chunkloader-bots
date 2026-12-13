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

  findWorker(username) {
    const target = String(username || '').trim();
    return this.workers.find((w) => w.config.username === target) || null;
  }

  sendChat(username, message) {
    const worker = this.findWorker(username);
    if (!worker) {
      return { ok: false, error: `Бот "${username}" не найден` };
    }
    return worker.sendManualChat(message);
  }

  reconnectBot(username) {
    const worker = this.findWorker(username);
    if (!worker) {
      return { ok: false, error: `Бот "${username}" не найден` };
    }
    return worker.forceReconnect();
  }

  reconnectAll() {
    for (const worker of this.workers) {
      worker.forceReconnect();
    }
  }

  setSneak(username, enabled) {
    const worker = this.findWorker(username);
    if (!worker) {
      return { ok: false, error: `Бот "${username}" не найден` };
    }
    return worker.setSneak(enabled);
  }

  setDefaultProxy(proxyObj) {
    for (const worker of this.workers) {
      if (!worker.config.proxy) {
        worker.config.proxy = proxyObj;
      }
    }
  }

  getBotMaps(username) {
    const worker = this.findWorker(username);
    if (!worker) {
      return null;
    }
    return worker.getMapsPayload();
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
