const fs = require('fs');
const path = require('path');

const ROOT_DIR = path.resolve(__dirname, '..');

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function deepMerge(target, source) {
  const result = { ...target };
  if (!isPlainObject(source)) {
    return result;
  }

  for (const [key, value] of Object.entries(source)) {
    if (isPlainObject(value) && isPlainObject(result[key])) {
      result[key] = deepMerge(result[key], value);
    } else if (Array.isArray(value)) {
      result[key] = value.map((item) => (isPlainObject(item) ? { ...item } : item));
    } else if (value !== undefined) {
      result[key] = value;
    }
  }

  return result;
}

function normalizeVersion(version) {
  if (version === undefined || version === null) {
    return false;
  }
  const str = String(version).trim();
  if (!str || str.toLowerCase() === 'auto') {
    return false;
  }
  return str;
}

function normalizeProxy(proxy, botLabel) {
  if (!proxy) {
    return null;
  }

  if (typeof proxy === 'string') {
    const trimmed = proxy.trim();
    if (!trimmed) {
      return null;
    }
    let parsed;
    try {
      parsed = new URL(trimmed.includes('://') ? trimmed : `socks5://${trimmed}`);
    } catch {
      throw new Error(`Bot "${botLabel}" has invalid proxy URL`);
    }
    const host = parsed.hostname;
    const port = Number(parsed.port);
    if (!host || !Number.isInteger(port) || port < 1 || port > 65535) {
      throw new Error(`Bot "${botLabel}" has invalid proxy host/port`);
    }
    return {
      host,
      port,
      username: parsed.username ? decodeURIComponent(parsed.username) : '',
      password: parsed.password ? decodeURIComponent(parsed.password) : '',
    };
  }

  if (isPlainObject(proxy)) {
    if (proxy.enabled === false) {
      return null;
    }
    const host = proxy.host ? String(proxy.host).trim() : '';
    const port = Number(proxy.port);
    if (!host) {
      return null;
    }
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new Error(`Bot "${botLabel}" has invalid proxy port: ${proxy.port}`);
    }
    return {
      host,
      port,
      username: String(proxy.username ?? proxy.userId ?? ''),
      password: String(proxy.password ?? ''),
    };
  }

  throw new Error(`Bot "${botLabel}" has unsupported proxy format`);
}

function loadRawConfig() {
  const envJson = process.env.BOTS_CONFIG_JSON;
  if (envJson && envJson.trim().length > 0) {
    try {
      return { raw: JSON.parse(envJson), source: 'BOTS_CONFIG_JSON' };
    } catch (err) {
      throw new Error(`Invalid JSON in BOTS_CONFIG_JSON: ${err.message}`);
    }
  }

  const botsPath = path.join(ROOT_DIR, 'bots.json');
  if (fs.existsSync(botsPath)) {
    return {
      raw: JSON.parse(fs.readFileSync(botsPath, 'utf8')),
      source: 'bots.json',
    };
  }

  const examplePath = path.join(ROOT_DIR, 'bots.example.json');
  if (fs.existsSync(examplePath)) {
    console.warn('[config] bots.json not found, falling back to bots.example.json');
    return {
      raw: JSON.parse(fs.readFileSync(examplePath, 'utf8')),
      source: 'bots.example.json',
    };
  }

  throw new Error('No configuration found: set BOTS_CONFIG_JSON or create bots.json');
}

function getEnvPasswordOverride(username) {
  const sanitized = String(username)
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '_');
  const envKey = `BOT_PASS_${sanitized}`;
  return process.env[envKey];
}

function loadConfig() {
  const { raw, source } = loadRawConfig();

  if (!isPlainObject(raw)) {
    throw new Error(`Configuration (${source}) must be a JSON object`);
  }

  if (!Array.isArray(raw.bots) || raw.bots.length === 0) {
    throw new Error(`Configuration (${source}) must contain a non-empty "bots" array`);
  }

  const serverDefaults = isPlainObject(raw.server) ? raw.server : {};
  const botDefaults = deepMerge(
    {
      auth: {
        enabled: true,
        registerCommand: '/register {password} {password}',
        loginCommand: '/login {password}',
        delayMs: 2000,
        fallbackLoginOnSpawn: true,
      },
      postJoinCommands: [],
      armSwing: {
        enabled: true,
        intervalMs: 15000,
        attackNearestEntity: false,
      },
      reconnect: {
        enabled: true,
        baseDelayMs: 10000,
        maxDelayMs: 120000,
      },
      proxy: null,
      sneak: true,
    },
    isPlainObject(raw.defaults) ? raw.defaults : {}
  );

  const staggerDelayMs =
    typeof raw.staggerDelayMs === 'number' && raw.staggerDelayMs >= 0
      ? raw.staggerDelayMs
      : 5000;

  const bots = raw.bots.map((botEntry, index) => {
    if (!isPlainObject(botEntry)) {
      throw new Error(`Bot entry at index ${index} must be an object`);
    }

    const merged = deepMerge(botDefaults, botEntry);
    const host = botEntry.host || serverDefaults.host;
    const port = Number(botEntry.port ?? serverDefaults.port ?? 25565);
    const version = normalizeVersion(botEntry.version ?? serverDefaults.version);
    const username = botEntry.username ? String(botEntry.username).trim() : '';

    if (!username) {
      throw new Error(`Bot entry at index ${index} is missing "username"`);
    }
    if (!host) {
      throw new Error(`Bot "${username}" is missing server "host"`);
    }
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new Error(`Bot "${username}" has invalid port: ${port}`);
    }

    const envPassword = getEnvPasswordOverride(username);
    const password = envPassword !== undefined ? envPassword : merged.password || '';

    return {
      username,
      password,
      host: String(host).trim(),
      port,
      version,
      auth: merged.auth,
      postJoinCommands: Array.isArray(merged.postJoinCommands) ? merged.postJoinCommands : [],
      armSwing: merged.armSwing,
      reconnect: merged.reconnect,
      proxy: normalizeProxy(merged.proxy, username),
      sneak: merged.sneak !== false,
    };
  });

  return {
    source,
    staggerDelayMs,
    bots,
  };
}

module.exports = {
  loadConfig,
};
