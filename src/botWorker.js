const mineflayer = require('mineflayer');

const MAX_LOG_ENTRIES = 20;
const ATTACK_RANGE_BLOCKS = 3.5;
const RESET_BACKOFF_AFTER_MS = 60000;
const WINDOW_POLL_INTERVAL_MS = 250;

function formatReason(reason) {
  if (reason === undefined || reason === null) {
    return 'unknown reason';
  }
  if (typeof reason === 'string') {
    return reason;
  }
  try {
    return JSON.stringify(reason);
  } catch {
    return String(reason);
  }
}

function matchesAny(text, patterns) {
  return patterns.some((pattern) => text.includes(pattern));
}

class BotWorker {
  /**
   * Manages the full connection, auth, post-join commands, arm-swing loop, and reconnect lifecycle for one alt bot.
   */
  constructor(config) {
    this.config = config;
    this.bot = null;
    this.status = 'stopped';
    this.connectedSince = null;
    this.reconnectCount = 0;
    this.reconnectAttempt = 0;
    this.lastEvent = 'Инициализация';
    this.lastError = null;
    this.recentLogs = [];

    this.stopped = false;
    this.authSent = false;
    this.postJoinStarted = false;
    this.timers = new Set();
    this.sleepCancelers = new Set();
    this.armSwingInterval = null;
    this.reconnectTimer = null;
  }

  sleep(ms) {
    const waitMs = Math.max(0, Number(ms) || 0);
    return new Promise((resolve) => {
      let settled = false;
      const finish = (cancelled) => {
        if (settled) return;
        settled = true;
        clearTimeout(id);
        this.sleepCancelers.delete(cancel);
        resolve(!cancelled);
      };
      const cancel = () => finish(true);
      const id = setTimeout(() => finish(false), waitMs);
      this.sleepCancelers.add(cancel);
    });
  }

  log(message, isError = false) {
    const timestamp = new Date().toISOString();
    const line = `[${timestamp}] [${this.config.username}] ${message}`;
    if (isError) {
      console.error(line);
      this.lastError = message;
    } else {
      console.log(line);
    }
    this.lastEvent = message;
    this.recentLogs.push(line);
    if (this.recentLogs.length > MAX_LOG_ENTRIES) {
      this.recentLogs.shift();
    }
  }

  scheduleTimeout(fn, delayMs) {
    const ms = Math.max(0, Number(delayMs) || 0);
    const id = setTimeout(() => {
      this.timers.delete(id);
      if (!this.stopped) {
        fn();
      }
    }, ms);
    this.timers.add(id);
    return id;
  }

  cleanupSessionTimers() {
    for (const id of this.timers) {
      clearTimeout(id);
    }
    this.timers.clear();

    for (const cancel of Array.from(this.sleepCancelers)) {
      cancel();
    }
    this.sleepCancelers.clear();

    if (this.armSwingInterval) {
      clearInterval(this.armSwingInterval);
      this.armSwingInterval = null;
    }
  }

  clearReconnectTimer() {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  start() {
    this.stopped = false;
    this.clearReconnectTimer();
    this.connect();
  }

  stop() {
    this.stopped = true;
    this.clearReconnectTimer();
    this.cleanupSessionTimers();
    this.status = 'stopped';
    if (this.bot) {
      try {
        this.bot.quit('Shutdown requested');
      } catch {
        // Ignore errors while tearing down socket on shutdown.
      }
      this.bot = null;
    }
    this.log('Бот остановлен');
  }

  connect() {
    if (this.stopped) {
      return;
    }

    this.cleanupSessionTimers();
    this.authSent = false;
    this.postJoinStarted = false;
    this.status = 'connecting';
    this.log(`Подключение к ${this.config.host}:${this.config.port}...`);

    const options = {
      host: this.config.host,
      port: this.config.port,
      username: this.config.username,
      auth: 'offline',
      hideErrors: false,
    };

    if (this.config.version) {
      options.version = this.config.version;
    }

    let bot;
    try {
      bot = mineflayer.createBot(options);
    } catch (err) {
      this.log(`Ошибка создания бота: ${err.message}`, true);
      this.scheduleReconnect();
      return;
    }

    this.bot = bot;
    this.bindEvents(bot);
  }

  bindEvents(bot) {
    let firstSpawnHandled = false;

    bot.on('login', () => {
      if (this.bot !== bot) return;
      this.connectedSince = Date.now();
      this.status = 'online';
      this.lastError = null;
      this.log('Успешный вход на сервер');
    });

    bot.on('messagestr', (message) => {
      if (this.bot !== bot || this.stopped) return;
      const clean = String(message || '').trim();
      if (clean) {
        const truncated = clean.length > 140 ? `${clean.slice(0, 140)}...` : clean;
        this.log(`[Чат] ${truncated}`);
      }
      this.handleChatAuth(bot, message);
    });

    bot.on('spawn', () => {
      if (this.bot !== bot || this.stopped) return;
      this.status = 'online';

      if (!firstSpawnHandled) {
        firstSpawnHandled = true;
        this.log('Бот заспавнился в мире');
        this.handlePostSpawnAuthAndCommands(bot);
      }
    });

    bot.on('kicked', (reason) => {
      if (this.bot !== bot) return;
      this.log(`Кикнут сервером: ${formatReason(reason)}`, true);
    });

    bot.on('error', (err) => {
      if (this.bot !== bot) return;
      this.log(`Ошибка соединения: ${err.message}`, true);
    });

    bot.on('end', (reason) => {
      if (this.bot !== bot) return;
      this.cleanupSessionTimers();
      this.bot = null;

      if (this.connectedSince && Date.now() - this.connectedSince >= RESET_BACKOFF_AFTER_MS) {
        this.reconnectAttempt = 0;
      }
      this.connectedSince = null;

      if (this.stopped) {
        this.status = 'stopped';
        return;
      }

      this.log(`Отключён (${reason || 'end'})`);
      this.scheduleReconnect();
    });
  }

  handleChatAuth(bot, rawMessage) {
    const authCfg = this.config.auth || {};
    if (!authCfg.enabled || !this.config.password || this.authSent) {
      return;
    }

    const lower = String(rawMessage || '').toLowerCase();
    const registerPatterns = ['/register', '/reg ', 'зарегистр', 'регистрац'];
    const loginPatterns = ['/login', '/l ', 'авториз', 'войдите', 'введите пароль'];

    let template = null;
    let actionLabel = null;

    if (matchesAny(lower, registerPatterns)) {
      template = authCfg.registerCommand || '/register {password} {password}';
      actionLabel = 'register';
    } else if (matchesAny(lower, loginPatterns)) {
      template = authCfg.loginCommand || '/login {password}';
      actionLabel = 'login';
    }

    if (!template) {
      return;
    }

    this.authSent = true;
    const delayMs = Number(authCfg.delayMs ?? 2000);
    const command = template.replaceAll('{password}', this.config.password);

    this.scheduleTimeout(() => {
      if (this.bot !== bot) return;
      this.safeChat(bot, command, `Отправлена команда авторизации (${actionLabel})`);
      this.runPostJoinCommands(bot);
    }, delayMs);
  }

  handlePostSpawnAuthAndCommands(bot) {
    const authCfg = this.config.auth || {};

    if (authCfg.enabled && this.config.password) {
      if (authCfg.fallbackLoginOnSpawn !== false) {
        const fallbackDelay = Number(authCfg.delayMs ?? 2000) + 1500;
        this.scheduleTimeout(() => {
          if (this.bot !== bot) return;
          if (!this.authSent) {
            this.authSent = true;
            const loginTemplate = authCfg.loginCommand || '/login {password}';
            const command = loginTemplate.replaceAll('{password}', this.config.password);
            this.safeChat(bot, command, 'Отправлен резервный /login после спавна');
            this.runPostJoinCommands(bot);
          } else {
            this.runPostJoinCommands(bot);
          }
        }, fallbackDelay);
      }
      return;
    }

    this.runPostJoinCommands(bot);
  }

  async runPostJoinCommands(bot) {
    if (this.postJoinStarted) {
      return;
    }
    this.postJoinStarted = true;

    const commands = this.config.postJoinCommands || [];
    for (const entry of commands) {
      if (this.stopped || this.bot !== bot) {
        return;
      }

      if (typeof entry === 'string') {
        const cleanCommand = entry.trim();
        if (!cleanCommand) continue;
        const ok = await this.sleep(3000);
        if (!ok || this.stopped || this.bot !== bot) return;
        this.safeChat(bot, cleanCommand, `Выполнена команда: ${cleanCommand}`);
        continue;
      }

      if (!entry || typeof entry !== 'object') {
        continue;
      }

      const stepType = entry.type || 'command';
      if (stepType === 'clickWindow') {
        const delayMs = Number(entry.delayMs ?? 1500);
        const ok = await this.sleep(delayMs);
        if (!ok || this.stopped || this.bot !== bot) return;
        await this.performWindowClick(bot, entry);
      } else {
        const command = entry.command ? String(entry.command).trim() : '';
        if (!command) continue;
        const delayMs = Number(entry.delayMs ?? 3000);
        const ok = await this.sleep(delayMs);
        if (!ok || this.stopped || this.bot !== bot) return;
        this.safeChat(bot, command, `Выполнена команда: ${command}`);
      }
    }

    if (!this.stopped && this.bot === bot) {
      this.startArmSwingLoop(bot);
    }
  }

  findMatchingWindowSlot(window, itemName, count) {
    if (!window || !Array.isArray(window.slots)) {
      return null;
    }
    const containerEnd =
      typeof window.inventoryStart === 'number'
        ? window.inventoryStart
        : window.slots.length;

    for (let slot = 0; slot < containerEnd; slot += 1) {
      const item = window.slots[slot];
      if (!item) continue;
      const nameOk = !itemName || (item.name && item.name.includes(itemName));
      const countOk = count === undefined || count === null || item.count === count;
      if (nameOk && countOk) {
        return { slot, item };
      }
    }
    return null;
  }

  async performWindowClick(bot, step) {
    const timeoutMs = Math.max(500, Number(step.timeoutMs ?? 10000));
    const itemName = step.itemName ? String(step.itemName).trim() : '';
    const count = step.count !== undefined && step.count !== null ? Number(step.count) : undefined;
    const fallbackSlot =
      step.fallbackSlot !== undefined && step.fallbackSlot !== null
        ? Number(step.fallbackSlot)
        : undefined;

    const deadline = Date.now() + timeoutMs;

    while (Date.now() <= deadline) {
      if (this.stopped || this.bot !== bot) {
        return;
      }

      const win = bot.currentWindow;
      if (win) {
        const match = this.findMatchingWindowSlot(win, itemName, count);
        if (match) {
          try {
            await bot.clickWindow(match.slot, 0, 0);
            this.log(
              `Клик по слоту ${match.slot} (${match.item.name} x${match.item.count})`
            );
          } catch (err) {
            this.log(`Ошибка клика по слоту ${match.slot}: ${err.message}`, true);
          }
          return;
        }
      }

      const ok = await this.sleep(WINDOW_POLL_INTERVAL_MS);
      if (!ok || this.stopped || this.bot !== bot) {
        return;
      }
    }

    const win = bot.currentWindow;
    if (
      win &&
      fallbackSlot !== undefined &&
      Number.isInteger(fallbackSlot) &&
      fallbackSlot >= 0 &&
      fallbackSlot < (typeof win.inventoryStart === 'number' ? win.inventoryStart : win.slots.length)
    ) {
      try {
        await bot.clickWindow(fallbackSlot, 0, 0);
        this.log(`Клик по запасному слоту ${fallbackSlot}`);
      } catch (err) {
        this.log(`Ошибка клика по запасному слоту ${fallbackSlot}: ${err.message}`, true);
      }
      return;
    }

    this.log(
      `Не найден предмет в GUI (itemName=${itemName || '*'}, count=${count ?? '*'})`,
      true
    );
  }

  safeChat(bot, text, logMessage) {
    try {
      bot.chat(text);
      if (logMessage) {
        this.log(logMessage);
      }
    } catch (err) {
      this.log(`Не удалось отправить "${text}": ${err.message}`, true);
    }
  }

  startArmSwingLoop(bot) {
    const swingCfg = this.config.armSwing || {};
    if (swingCfg.enabled === false) {
      return;
    }

    const intervalMs = Math.max(500, Number(swingCfg.intervalMs ?? 15000));
    const attackNearest = Boolean(swingCfg.attackNearestEntity);

    if (this.armSwingInterval) {
      clearInterval(this.armSwingInterval);
    }

    this.armSwingInterval = setInterval(() => {
      if (this.stopped || this.bot !== bot || !bot.entity) {
        return;
      }

      try {
        if (attackNearest) {
          const target = bot.nearestEntity((entity) => {
            if (!entity || entity === bot.entity || !entity.position) {
              return false;
            }
            const isTargetType =
              entity.type === 'mob' ||
              entity.type === 'hostile' ||
              entity.type === 'player';
            return (
              isTargetType &&
              bot.entity.position.distanceTo(entity.position) <= ATTACK_RANGE_BLOCKS
            );
          });

          if (target) {
            bot.attack(target);
            return;
          }
        }

        bot.swingArm('right');
      } catch (err) {
        this.log(`Ошибка при взмахе/атаке: ${err.message}`, true);
      }
    }, intervalMs);
  }

  scheduleReconnect() {
    const reconnectCfg = this.config.reconnect || {};
    if (this.stopped || reconnectCfg.enabled === false || this.reconnectTimer) {
      return;
    }

    const baseDelayMs = Math.max(1000, Number(reconnectCfg.baseDelayMs ?? 10000));
    const maxDelayMs = Math.max(baseDelayMs, Number(reconnectCfg.maxDelayMs ?? 120000));

    this.reconnectAttempt += 1;
    this.reconnectCount += 1;
    const delayMs = Math.min(
      baseDelayMs * Math.pow(2, this.reconnectAttempt - 1),
      maxDelayMs
    );

    this.status = 'reconnecting';
    this.log(`Переподключение через ${Math.round(delayMs / 1000)} сек...`);

    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.stopped) {
        this.connect();
      }
    }, delayMs);
  }

  getStatus() {
    let position = null;
    if (this.bot && this.bot.entity && this.bot.entity.position) {
      const pos = this.bot.entity.position;
      position = {
        x: Math.round(pos.x),
        y: Math.round(pos.y),
        z: Math.round(pos.z),
      };
    }

    return {
      username: this.config.username,
      server: `${this.config.host}:${this.config.port}`,
      status: this.status,
      connectedSince: this.connectedSince
        ? new Date(this.connectedSince).toISOString()
        : null,
      reconnectCount: this.reconnectCount,
      position,
      lastEvent: this.lastEvent,
      lastError: this.lastError,
      recentLogs: [...this.recentLogs],
    };
  }
}

module.exports = {
  BotWorker,
};
