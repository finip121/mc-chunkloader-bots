const fs = require('fs');
const net = require('net');
const path = require('path');
const { spawn } = require('child_process');

const SOCKS_HOST = '127.0.0.1';
const SOCKS_PORT = 10808;
const XRAY_BIN = path.resolve(__dirname, '..', 'bin', 'xray');
const XRAY_CONFIG_PATH = '/tmp/xray-config.json';
const PRIORITY_KEYWORDS = [
  'россия',
  'германия',
  'нидерланды',
  'польша',
  'финляндия',
  'латвия',
  'эстония',
  'швеция',
  'франция',
  'авто',
];

function decodeSubscriptionBody(raw) {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '';
  if (/^(vless|vmess|trojan|ss|hysteria2?):\/\//i.test(trimmed)) {
    return trimmed;
  }
  const clean = trimmed.replace(/\s+/g, '');
  const pad = clean.length % 4;
  const padded = pad > 0 ? clean + '='.repeat(4 - pad) : clean;
  try {
    return Buffer.from(padded, 'base64').toString('utf8');
  } catch {
    return trimmed;
  }
}

function parseVlessReality(uri) {
  let parsed;
  try {
    parsed = new URL(uri);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'vless:') return null;

  const params = parsed.searchParams;
  const security = (params.get('security') || '').toLowerCase();
  const network = (params.get('type') || 'tcp').toLowerCase();
  if (security !== 'reality' || network !== 'tcp') {
    return null;
  }

  const host = parsed.hostname;
  const port = Number(parsed.port || 443);
  const uuid = decodeURIComponent(parsed.username || '');
  const pbk = params.get('pbk') || '';
  const sni = params.get('sni') || '';
  if (!host || !port || !uuid || !pbk || !sni) {
    return null;
  }

  let label = host;
  if (parsed.hash && parsed.hash.length > 1) {
    try {
      label = decodeURIComponent(parsed.hash.slice(1)).trim() || host;
    } catch {
      label = parsed.hash.slice(1).trim() || host;
    }
  }

  return {
    label,
    host,
    port,
    uuid,
    encryption: params.get('encryption') || 'none',
    flow: params.get('flow') || '',
    sni,
    fp: params.get('fp') || 'chrome',
    pbk,
    sid: params.get('sid') || '',
    spx: params.get('spx') || '/',
  };
}

function waitForPort(host, port, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve) => {
    const tryConnect = () => {
      const socket = net.createConnection({ host, port });
      socket.once('connect', () => {
        socket.destroy();
        resolve(true);
      });
      socket.once('error', () => {
        socket.destroy();
        if (Date.now() >= deadline) {
          resolve(false);
        } else {
          setTimeout(tryConnect, 200);
        }
      });
    };
    tryConnect();
  });
}

class VpnManager {
  /**
   * Manages an xray-core VLESS Reality tunnel exposing a local SOCKS5 proxy for alt bots.
   */
  constructor() {
    this.subscriptionUrl = (process.env.VPN_SUBSCRIPTION_URL || '').trim();
    this.defaultMatch = (process.env.VPN_NODE_MATCH || 'Россия').trim().toLowerCase();
    this.enabled = Boolean(this.subscriptionUrl);
    this.status = this.enabled ? 'starting' : 'disabled';
    this.nodes = [];
    this.activeNode = null;
    this.lastError = null;
    this.proc = null;
    this.recentLogs = [];
  }

  addLog(line) {
    const clean = String(line || '').trim();
    if (!clean) return;
    this.recentLogs.push(clean);
    if (this.recentLogs.length > 12) {
      this.recentLogs.shift();
    }
  }

  async fetchSubscription() {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);
    try {
      const res = await fetch(this.subscriptionUrl, {
        headers: { 'User-Agent': 'v2rayN/6.0' },
        signal: controller.signal,
      });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      const raw = await res.text();
      const decoded = decodeSubscriptionBody(raw);
      const lines = decoded
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean);

      const seenLabels = new Set();
      const parsed = [];
      for (const line of lines) {
        const node = parseVlessReality(line);
        if (!node || seenLabels.has(node.label)) continue;
        seenLabels.add(node.label);
        parsed.push(node);
      }

      parsed.sort((a, b) => {
        const la = a.label.toLowerCase();
        const lb = b.label.toLowerCase();
        const pa = PRIORITY_KEYWORDS.findIndex((k) => la.includes(k));
        const pb = PRIORITY_KEYWORDS.findIndex((k) => lb.includes(k));
        const rankA = pa === -1 ? 999 : pa;
        const rankB = pb === -1 ? 999 : pb;
        return rankA - rankB;
      });

      this.nodes = parsed.slice(0, 40).map((node, index) => ({
        ...node,
        index,
      }));

      if (this.nodes.length === 0) {
        throw new Error('Подписка не содержит подходящих VLESS Reality узлов');
      }
      return this.nodes;
    } finally {
      clearTimeout(timer);
    }
  }

  buildXrayConfig(node) {
    const user = {
      id: node.uuid,
      encryption: node.encryption || 'none',
    };
    if (node.flow) {
      user.flow = node.flow;
    }

    return {
      log: { loglevel: 'warning' },
      inbounds: [
        {
          tag: 'socks-in',
          listen: SOCKS_HOST,
          port: SOCKS_PORT,
          protocol: 'socks',
          settings: {
            auth: 'noauth',
            udp: true,
          },
        },
      ],
      outbounds: [
        {
          tag: 'proxy',
          protocol: 'vless',
          settings: {
            vnext: [
              {
                address: node.host,
                port: node.port,
                users: [user],
              },
            ],
          },
          streamSettings: {
            network: 'tcp',
            security: 'reality',
            realitySettings: {
              show: false,
              fingerprint: node.fp || 'chrome',
              serverName: node.sni,
              publicKey: node.pbk,
              shortId: node.sid || '',
              spiderX: node.spx || '/',
            },
          },
        },
      ],
    };
  }

  stop() {
    if (this.proc) {
      try {
        this.proc.kill('SIGTERM');
      } catch {
        // Ignore termination errors.
      }
      this.proc = null;
    }
    if (this.enabled) {
      this.status = 'stopped';
    }
  }

  async startNode(nodeIndex) {
    if (!this.enabled) {
      return { ok: false, error: 'VPN_SUBSCRIPTION_URL не задан' };
    }
    if (!fs.existsSync(XRAY_BIN)) {
      this.status = 'error';
      this.lastError = 'Бинарник xray не найден';
      return { ok: false, error: this.lastError };
    }

    const node = this.nodes[nodeIndex] || this.nodes[0];
    if (!node) {
      this.status = 'error';
      this.lastError = 'Нет доступных VPN-узлов';
      return { ok: false, error: this.lastError };
    }

    this.stop();
    this.status = 'starting';
    this.lastError = null;

    const configJson = JSON.stringify(this.buildXrayConfig(node), null, 2);
    fs.writeFileSync(XRAY_CONFIG_PATH, configJson, { mode: 0o600 });

    const child = spawn(XRAY_BIN, ['run', '-c', XRAY_CONFIG_PATH], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    this.proc = child;

    child.stdout.on('data', (buf) => this.addLog(buf.toString('utf8')));
    child.stderr.on('data', (buf) => this.addLog(buf.toString('utf8')));

    child.on('exit', (code, signal) => {
      if (this.proc === child) {
        this.proc = null;
        if (this.status !== 'stopped') {
          this.status = 'error';
          this.lastError = `xray завершился (code=${code}, signal=${signal})`;
          console.error(`[vpn] ${this.lastError}`);
        }
      }
    });

    const ready = await waitForPort(SOCKS_HOST, SOCKS_PORT, 5000);
    if (!ready || this.proc !== child) {
      this.status = 'error';
      this.lastError =
        this.recentLogs[this.recentLogs.length - 1] ||
        'Не удалось запустить локальный SOCKS5 порт xray';
      return { ok: false, error: this.lastError };
    }

    this.activeNode = {
      index: node.index,
      label: node.label,
      host: node.host,
      port: node.port,
    };
    this.status = 'running';
    console.log(`[vpn] Active Quattro node: ${node.label} (${node.host}:${node.port})`);
    return { ok: true, activeNode: this.activeNode };
  }

  async init() {
    if (!this.enabled) {
      console.log('[vpn] VPN_SUBSCRIPTION_URL not set, running without built-in VPN');
      return null;
    }

    try {
      await this.fetchSubscription();
      const preferred = this.nodes.find((n) =>
        n.label.toLowerCase().includes(this.defaultMatch)
      );
      const startIndex = preferred ? preferred.index : 0;
      const result = await this.startNode(startIndex);
      if (!result.ok) {
        console.error(`[vpn] Startup failed: ${result.error}`);
        return null;
      }
      return `socks5://${SOCKS_HOST}:${SOCKS_PORT}`;
    } catch (err) {
      this.status = 'error';
      this.lastError = err.message;
      console.error(`[vpn] Initialization error: ${err.message}`);
      return null;
    }
  }

  async switchNode(index) {
    if (!this.enabled) {
      return { ok: false, error: 'VPN не настроен' };
    }
    if (this.nodes.length === 0) {
      await this.fetchSubscription();
    }
    const idx = Number(index);
    if (!Number.isInteger(idx) || idx < 0 || idx >= this.nodes.length) {
      return { ok: false, error: 'Некорректный индекс VPN-узла' };
    }
    return this.startNode(idx);
  }

  getStatus() {
    return {
      enabled: this.enabled,
      status: this.status,
      proxyUrl: this.status === 'running' ? `socks5://${SOCKS_HOST}:${SOCKS_PORT}` : null,
      activeNode: this.activeNode,
      lastError: this.lastError,
      nodes: this.nodes.map((n) => ({
        index: n.index,
        label: n.label,
      })),
    };
  }
}

module.exports = {
  VpnManager,
};
