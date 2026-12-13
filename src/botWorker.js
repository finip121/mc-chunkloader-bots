const mineflayer = require('mineflayer');
const { SocksClient } = require('socks');

const MAX_LOG_ENTRIES = 20;
const ATTACK_RANGE_BLOCKS = 3.5;
const RESET_BACKOFF_AFTER_MS = 60000;
const WINDOW_POLL_INTERVAL_MS = 250;
const MAX_STORED_MAPS = 36;

function extractChatText(node) {
  if (node === undefined || node === null) {
    return '';
  }
  if (typeof node === 'string' || typeof node === 'number') {
    return String(node);
  }
  if (Array.isArray(node)) {
    return node.map(extractChatText).join('');
  }
  if (typeof node !== 'object') {
    return '';
  }

  // Handle Minecraft NBT compound format: { type: 'compound', value: { text: { value: '...' }, extra: { value: { value: [...] } } } }
  if (node.type && node.value !== undefined) {
    return extractChatText(node.value);
  }

  let out = '';
  if (node.text !== undefined) {
    out += extractChatText(node.text);
  }
  if (node.extra !== undefined) {
    out += extractChatText(node.extra);
  }
  if (!out && node.value !== undefined) {
    out += extractChatText(node.value);
  }
  return out;
}

function formatReason(reason) {
  if (reason === undefined || reason === null) {
    return 'unknown reason';
  }
  if (typeof reason === 'string') {
    return reason;
  }
  const extracted = extractChatText(reason).replace(/\s+/g, ' ').trim();
  if (extracted) {
    return extracted;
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
    this.waitingForVerification = false;
    this.sneaking = config.sneak !== false;
    this.timers = new Set();
    this.sleepCancelers = new Set();
    this.armSwingInterval = null;
    this.reconnectTimer = null;

    this.maps = new Map();
    this.mapUpdatedAt = null;
    this.mapVersion = 0;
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
    this.waitingForVerification = false;
    this.maps.clear();
    this.mapUpdatedAt = null;
    this.mapVersion += 1;
    this.status = 'connecting';
    const proxy = this.config.proxy;
    if (proxy) {
      this.log(
        `Подключение к ${this.config.host}:${this.config.port} через SOCKS5 ${proxy.host}:${proxy.port}...`
      );
    } else {
      this.log(`Подключение к ${this.config.host}:${this.config.port}...`);
    }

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

    if (proxy) {
      options.connect = (client) => {
        const socksOptions = {
          proxy: {
            host: proxy.host,
            port: proxy.port,
            type: 5,
          },
          command: 'connect',
          destination: {
            host: this.config.host,
            port: this.config.port,
          },
          timeout: 15000,
        };

        if (proxy.username || proxy.password) {
          socksOptions.proxy.userId = proxy.username;
          socksOptions.proxy.password = proxy.password;
        }

        SocksClient.createConnection(socksOptions, (err, info) => {
          if (err) {
            client.emit('error', new Error(`SOCKS5 proxy error: ${err.message}`));
            return;
          }
          client.setSocket(info.socket);
          client.emit('connect');
        });
      };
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
        const lower = clean.toLowerCase();
        if (lower.includes('проверка пройдена')) {
          this.waitingForVerification = false;
          this.scheduleTimeout(() => {
            if (this.bot === bot) {
              this.applySneak(bot);
            }
          }, 1000);
        } else if (matchesAny(lower, ['картинки', 'капч', 'проверк'])) {
          this.waitingForVerification = true;
        }
      }
      this.handleChatAuth(bot, message);
    });

    if (bot._client && typeof bot._client.on === 'function') {
      bot._client.on('map', (packet) => {
        if (this.bot !== bot || this.stopped || !packet) return;
        this.handleMapPacket(packet);
      });
    }

    bot.on('spawn', () => {
      if (this.bot !== bot || this.stopped) return;
      this.status = 'online';

      if (!firstSpawnHandled) {
        firstSpawnHandled = true;
        this.log('Бот заспавнился в мире');
        this.handlePostSpawnAuthAndCommands(bot);
      }

      if (!this.waitingForVerification && this.sneaking) {
        this.applySneak(bot);
        this.scheduleTimeout(() => {
          if (this.bot === bot) {
            this.applySneak(bot);
          }
        }, 1000);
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
      this.waitingForVerification = false;
      this.maps.clear();
      this.mapUpdatedAt = null;
      this.mapVersion += 1;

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
          if (this.waitingForVerification) {
            return;
          }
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

  applySneak(bot) {
    if (
      this.stopped ||
      this.bot !== bot ||
      !bot.entity ||
      this.waitingForVerification
    ) {
      return;
    }
    try {
      bot.setControlState('sneak', Boolean(this.sneaking));
    } catch {
      // Ignore control state errors during world transitions.
    }
  }

  setSneak(enabled) {
    this.sneaking = Boolean(enabled);
    if (this.bot && this.bot.entity) {
      try {
        this.bot.setControlState('sneak', this.sneaking);
      } catch {
        // Ignore control state errors.
      }
    }
    this.log(`Шифт ${this.sneaking ? 'включён' : 'выключен'}`);
    return { ok: true, sneaking: this.sneaking };
  }

  startArmSwingLoop(bot) {
    this.applySneak(bot);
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

      this.applySneak(bot);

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

  handleMapPacket(packet) {
    const colsRaw = Number(packet.columns || 0);
    const rowsRaw = Number(packet.rows || 0);
    const cols = colsRaw < 0 ? colsRaw + 256 : colsRaw;
    const rows = rowsRaw < 0 ? rowsRaw + 256 : rowsRaw;
    const xRaw = Number(packet.x || 0);
    const zRaw = Number(packet.y ?? packet.z ?? 0);
    const offsetX = xRaw < 0 ? xRaw + 256 : xRaw;
    const offsetZ = zRaw < 0 ? zRaw + 256 : zRaw;

    if (cols <= 0 || rows <= 0 || !packet.data) {
      return;
    }

    const mapId = Number(packet.itemDamage ?? 0);
    let entry = this.maps.get(mapId);
    if (!entry) {
      if (this.maps.size >= MAX_STORED_MAPS) {
        const oldestKey = this.maps.keys().next().value;
        this.maps.delete(oldestKey);
      }
      entry = { pixels: new Uint8Array(128 * 128), updatedAt: Date.now() };
      this.maps.set(mapId, entry);
    }

    for (let row = 0; row < rows; row += 1) {
      for (let col = 0; col < cols; col += 1) {
        const targetX = offsetX + col;
        const targetZ = offsetZ + row;
        if (targetX >= 0 && targetX < 128 && targetZ >= 0 && targetZ < 128) {
          const idx = col + row * cols;
          if (idx < packet.data.length) {
            entry.pixels[targetX + targetZ * 128] = packet.data[idx] & 0xff;
          }
        }
      }
    }

    entry.updatedAt = Date.now();
    this.mapUpdatedAt = entry.updatedAt;
    this.mapVersion += 1;
  }

  extractMapIdFromFrame(entity) {
    if (!entity || !Array.isArray(entity.metadata)) {
      return null;
    }

    for (const meta of entity.metadata) {
      if (!meta || typeof meta !== 'object' || meta.present === false) {
        continue;
      }

      if (meta.nbt && meta.nbt.value && meta.nbt.value.map && meta.nbt.value.map.value !== undefined) {
        return Number(meta.nbt.value.map.value);
      }

      if (Array.isArray(meta.components)) {
        for (const comp of meta.components) {
          if (comp && comp.type === 'map_id') {
            const val = comp.data ?? comp.value;
            if (val !== undefined && val !== null) {
              return Number(typeof val === 'object' ? val.id ?? val.value : val);
            }
          }
        }
      } else if (meta.components && typeof meta.components === 'object') {
        const mapComp = meta.components.map_id ?? meta.components['minecraft:map_id'];
        if (mapComp !== undefined && mapComp !== null) {
          return Number(typeof mapComp === 'object' ? mapComp.data ?? mapComp.value : mapComp);
        }
      }

      if (typeof meta.itemDamage === 'number' && this.maps.has(meta.itemDamage)) {
        return meta.itemDamage;
      }
    }

    return null;
  }

  getMapsPayload() {
    const updatedAt = this.mapUpdatedAt
      ? new Date(this.mapUpdatedAt).toISOString()
      : null;

    if (this.maps.size === 0) {
      return {
        version: this.mapVersion,
        layout: 'grid',
        cols: 0,
        rows: 0,
        updatedAt,
        tiles: [],
      };
    }

    const frames = [];
    const entities = this.bot && this.bot.entities ? Object.values(this.bot.entities) : [];
    const botPos = this.bot && this.bot.entity ? this.bot.entity.position : null;

    for (const entity of entities) {
      if (!entity || !entity.position) continue;
      const name = String(entity.name || '').toLowerCase();
      const disp = String(entity.displayName || '').toLowerCase();
      if (
        name !== 'item_frame' &&
        name !== 'glow_item_frame' &&
        !disp.includes('item frame')
      ) {
        continue;
      }
      const mapId = this.extractMapIdFromFrame(entity);
      if (mapId !== null && this.maps.has(mapId)) {
        frames.push({
          id: mapId,
          x: Math.round(entity.position.x * 2) / 2,
          y: Math.round(entity.position.y * 2) / 2,
          z: Math.round(entity.position.z * 2) / 2,
        });
      }
    }

    if (frames.length >= 2 && botPos) {
      const xs = frames.map((f) => f.x);
      const ys = frames.map((f) => f.y);
      const zs = frames.map((f) => f.z);
      const rangeX = Math.max(...xs) - Math.min(...xs);
      const rangeZ = Math.max(...zs) - Math.min(...zs);

      const uniqueY = Array.from(new Set(ys)).sort((a, b) => b - a);
      const alongX = rangeX >= rangeZ;
      const horizValues = Array.from(new Set(alongX ? xs : zs));

      if (alongX) {
        const avgZ = zs.reduce((sum, v) => sum + v, 0) / zs.length;
        horizValues.sort((a, b) => (avgZ > botPos.z ? b - a : a - b));
      } else {
        const avgX = xs.reduce((sum, v) => sum + v, 0) / xs.length;
        horizValues.sort((a, b) => (avgX > botPos.x ? a - b : b - a));
      }

      const tiles = [];
      const seenIds = new Set();

      for (const frame of frames) {
        if (seenIds.has(frame.id)) continue;
        seenIds.add(frame.id);
        const col = horizValues.indexOf(alongX ? frame.x : frame.z);
        const row = uniqueY.indexOf(frame.y);
        const entry = this.maps.get(frame.id);
        tiles.push({
          id: frame.id,
          col,
          row,
          base64: Buffer.from(entry.pixels).toString('base64'),
        });
      }

      for (const [id, entry] of this.maps.entries()) {
        if (!seenIds.has(id)) {
          tiles.push({
            id,
            col: null,
            row: null,
            base64: Buffer.from(entry.pixels).toString('base64'),
          });
        }
      }

      return {
        version: this.mapVersion,
        layout: 'frames',
        cols: horizValues.length,
        rows: uniqueY.length,
        updatedAt,
        tiles,
      };
    }

    const sortedEntries = Array.from(this.maps.entries()).sort((a, b) => a[0] - b[0]);
    return {
      version: this.mapVersion,
      layout: 'grid',
      cols: null,
      rows: null,
      updatedAt,
      tiles: sortedEntries.map(([id, entry]) => ({
        id,
        base64: Buffer.from(entry.pixels).toString('base64'),
      })),
    };
  }

  sendManualChat(text) {
    if (!this.bot) {
      return { ok: false, error: 'Бот сейчас не подключён' };
    }
    const clean = String(text ?? '').trim();
    if (!clean) {
      return { ok: false, error: 'Пустое сообщение' };
    }
    this.safeChat(this.bot, clean, `[Ручной ввод] Отправлено: ${clean}`);
    return { ok: true };
  }

  forceReconnect() {
    this.stopped = false;
    this.cleanupSessionTimers();
    this.clearReconnectTimer();
    if (this.bot) {
      const oldBot = this.bot;
      this.bot = null;
      try {
        oldBot.quit('Manual reconnect');
      } catch {
        // Ignore quit errors on stale socket.
      }
    }
    this.reconnectAttempt = 0;
    this.connect();
    return { ok: true };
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
      proxy: this.config.proxy
        ? `${this.config.proxy.host}:${this.config.proxy.port}`
        : null,
      status: this.status,
      connectedSince: this.connectedSince
        ? new Date(this.connectedSince).toISOString()
        : null,
      reconnectCount: this.reconnectCount,
      sneaking: this.sneaking,
      position,
      hasMap: this.maps.size > 0,
      mapCount: this.maps.size,
      mapVersion: this.mapVersion,
      mapUpdatedAt: this.mapUpdatedAt
        ? new Date(this.mapUpdatedAt).toISOString()
        : null,
      lastEvent: this.lastEvent,
      lastError: this.lastError,
      recentLogs: [...this.recentLogs],
    };
  }
}

module.exports = {
  BotWorker,
};
