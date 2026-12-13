const http = require('http');

const MAX_BODY_BYTES = 8192;

const STATUS_BADGES = {
  online: { label: 'Онлайн', bg: '#123d28', fg: '#5ee39a' },
  connecting: { label: 'Подключение', bg: '#3d3112', fg: '#f6c756' },
  reconnecting: { label: 'Переподключение', bg: '#3d2512', fg: '#f59f56' },
  starting: { label: 'Запуск', bg: '#262d3d', fg: '#8ab4f8' },
  stopped: { label: 'Остановлен', bg: '#3d161b', fg: '#f47b84' },
};

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];

    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error('Request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(new Error('Invalid JSON body'));
      }
    });

    req.on('error', (err) => reject(err));
  });
}

function renderDashboardHtml(initialSummary, initialUptime, initialVpn) {
  const initialJson = JSON.stringify({
    uptimeSeconds: initialUptime,
    vpn: initialVpn || null,
    ...initialSummary,
  }).replace(/</g, '\\u003c');

  return `<!DOCTYPE html>
<html lang="ru">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Minecraft Chunk-Loader Bots</title>
  <style>
    :root { color-scheme: dark; }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 24px;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      background: #0d1117;
      color: #e6edf3;
    }
    .container { max-width: 1220px; margin: 0 auto; }
    header {
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      align-items: center;
      gap: 12px;
      margin-bottom: 20px;
    }
    h1 { margin: 0; font-size: 22px; }
    .stats { display: flex; gap: 12px; flex-wrap: wrap; }
    .stat {
      background: #161b22;
      border: 1px solid #30363d;
      border-radius: 8px;
      padding: 8px 14px;
      font-size: 14px;
    }
    .bot-card {
      background: #161b22;
      border: 1px solid #30363d;
      border-radius: 10px;
      margin-bottom: 18px;
      overflow: hidden;
    }
    .bot-header {
      background: #1c2128;
      padding: 12px 16px;
      border-bottom: 1px solid #21262d;
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      align-items: center;
      gap: 10px;
    }
    .bot-title { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
    .badge {
      display: inline-block;
      padding: 3px 10px;
      border-radius: 999px;
      font-size: 12px;
      font-weight: 600;
      white-space: nowrap;
    }
    .bot-meta {
      display: flex;
      gap: 16px;
      flex-wrap: wrap;
      font-size: 13px;
      color: #8b949e;
      padding: 10px 16px;
      border-bottom: 1px solid #21262d;
    }
    .bot-body {
      display: grid;
      grid-template-columns: minmax(320px, 540px) 1fr;
      gap: 16px;
      padding: 16px;
    }
    @media (max-width: 900px) {
      .bot-body { grid-template-columns: 1fr; }
    }
    .map-box {
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 10px;
      background: #0d1117;
      border: 1px solid #30363d;
      border-radius: 8px;
      padding: 12px;
    }
    .map-canvas {
      width: 100%;
      max-width: 512px;
      height: auto;
      image-rendering: pixelated;
      background: #161b22;
      border: 1px solid #30363d;
      border-radius: 4px;
    }
    .map-controls {
      width: 100%;
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      align-items: center;
      gap: 8px;
      font-size: 12px;
      color: #8b949e;
    }
    .map-controls label {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      cursor: pointer;
    }
    .map-select {
      background: #161b22;
      color: #e6edf3;
      border: 1px solid #30363d;
      border-radius: 4px;
      padding: 3px 6px;
      font-size: 12px;
    }
    .map-caption { font-size: 12px; color: #8b949e; text-align: center; }
    .controls-col {
      display: flex;
      flex-direction: column;
      gap: 12px;
      min-width: 0;
    }
    .chat-form {
      display: flex;
      gap: 8px;
      flex-wrap: wrap;
    }
    .chat-input {
      flex: 1;
      min-width: 180px;
      background: #0d1117;
      color: #e6edf3;
      border: 1px solid #30363d;
      border-radius: 6px;
      padding: 9px 12px;
      font-size: 14px;
    }
    .btn {
      background: #238636;
      color: #ffffff;
      border: none;
      border-radius: 6px;
      padding: 9px 14px;
      font-size: 13px;
      font-weight: 600;
      cursor: pointer;
    }
    .btn:hover { background: #2ea043; }
    .btn-secondary {
      background: #21262d;
      color: #c9d1d9;
      border: 1px solid #30363d;
    }
    .btn-secondary:hover { background: #30363d; }
    .action-msg { font-size: 12px; min-height: 16px; color: #5ee39a; }
    .action-msg.err { color: #f47b84; }
    .log-box {
      margin: 0;
      padding: 12px;
      background: #0d1117;
      border: 1px solid #30363d;
      border-radius: 8px;
      font-size: 12px;
      line-height: 1.5;
      color: #c9d1d9;
      white-space: pre-wrap;
      word-break: break-word;
      height: 250px;
      overflow-y: auto;
    }
    code {
      background: #0d1117;
      padding: 2px 6px;
      border-radius: 4px;
      font-size: 12px;
      color: #e6edf3;
    }
    .vpn-bar {
      display: none;
      flex-wrap: wrap;
      align-items: center;
      gap: 10px;
      background: #161b22;
      border: 1px solid #30363d;
      border-radius: 10px;
      padding: 12px 16px;
      margin-bottom: 18px;
      font-size: 13px;
    }
    .vpn-bar.visible { display: flex; }
    .vpn-select {
      flex: 1;
      min-width: 220px;
      max-width: 420px;
      background: #0d1117;
      color: #e6edf3;
      border: 1px solid #30363d;
      border-radius: 6px;
      padding: 7px 10px;
      font-size: 13px;
    }
    footer {
      margin-top: 14px;
      color: #8b949e;
      font-size: 12px;
      display: flex;
      justify-content: space-between;
      flex-wrap: wrap;
      gap: 8px;
    }
    a { color: #58a6ff; text-decoration: none; }
  </style>
</head>
<body>
  <div class="container">
    <header>
      <h1>Твинк-боты (Chunk-Loader 24/7)</h1>
      <div class="stats">
        <div class="stat">Онлайн: <strong id="stat-online">—</strong></div>
        <div class="stat">Аптайм: <strong id="stat-uptime">—</strong></div>
      </div>
    </header>

    <div id="vpn-bar" class="vpn-bar">
      <strong>Quattro VPN:</strong>
      <span id="vpn-status" class="badge">—</span>
      <select id="vpn-select" class="vpn-select"></select>
      <button id="vpn-switch-btn" type="button" class="btn btn-secondary">Сменить сервер VPN</button>
      <span id="vpn-msg" class="action-msg"></span>
    </div>

    <div id="bots-container"></div>

    <footer>
      <span>Статус, карты и логи обновляются каждые 2.5 сек без перезагрузки</span>
      <span>API: <a href="/health">/health</a> | <a href="/api/status">/api/status</a></span>
    </footer>
  </div>

  <script>
    const STATUS_BADGES = ${JSON.stringify(STATUS_BADGES)};
    const BASE_COLORS = [
      [0,0,0],[127,178,56],[247,233,163],[199,199,199],[255,0,0],[160,160,255],
      [167,167,167],[0,124,0],[255,255,255],[164,168,184],[151,109,77],[112,112,112],
      [64,64,255],[143,119,72],[255,252,245],[216,127,51],[178,76,216],[102,153,216],
      [229,229,51],[127,204,25],[242,127,165],[76,76,76],[153,153,153],[76,127,153],
      [127,63,178],[51,76,178],[102,76,51],[102,127,51],[153,51,51],[25,25,25],
      [250,238,77],[92,219,213],[74,128,255],[0,217,58],[129,86,49],[112,2,0],
      [209,177,161],[159,82,36],[149,87,108],[112,108,138],[186,133,36],[103,117,53],
      [160,77,78],[57,41,35],[135,107,98],[87,92,92],[122,73,88],[76,62,92],
      [76,50,35],[76,82,42],[142,60,46],[37,22,16],[189,48,49],[148,63,97],
      [92,25,29],[22,126,134],[58,142,140],[86,44,62],[20,180,133],[100,100,100],
      [216,175,147],[127,167,150]
    ];
    const SHADE_MULTS = [180, 220, 255, 135];

    function formatDuration(seconds) {
      const s = Math.max(0, Math.floor(seconds || 0));
      const d = Math.floor(s / 86400);
      const h = Math.floor((s % 86400) / 3600);
      const m = Math.floor((s % 3600) / 60);
      const sec = s % 60;
      const parts = [];
      if (d > 0) parts.push(d + 'д');
      if (h > 0 || d > 0) parts.push(h + 'ч');
      if (m > 0 || h > 0 || d > 0) parts.push(m + 'м');
      parts.push(sec + 'с');
      return parts.join(' ');
    }

    function autoPickCols(n) {
      if (n <= 1) return 1;
      if (n === 2 || n === 4) return 2;
      if (n === 3 || n === 6 || n === 9) return 3;
      if (n === 8 || n === 12) return 4;
      if (n === 10 || n === 15) return 5;
      return Math.ceil(Math.sqrt(n));
    }

    function paintTile(ctx, base64, offsetX, offsetY) {
      if (!base64) return;
      const binary = atob(base64);
      const img = ctx.createImageData(128, 128);
      const len = Math.min(binary.length, 128 * 128);
      for (let i = 0; i < len; i++) {
        const colorId = binary.charCodeAt(i);
        const baseIdx = Math.floor(colorId / 4);
        const shadeIdx = colorId % 4;
        const p = i * 4;
        if (baseIdx <= 0 || baseIdx >= BASE_COLORS.length) {
          img.data[p] = 13;
          img.data[p + 1] = 17;
          img.data[p + 2] = 23;
          img.data[p + 3] = 255;
        } else {
          const rgb = BASE_COLORS[baseIdx];
          const mult = SHADE_MULTS[shadeIdx] / 255;
          img.data[p] = Math.floor(rgb[0] * mult);
          img.data[p + 1] = Math.floor(rgb[1] * mult);
          img.data[p + 2] = Math.floor(rgb[2] * mult);
          img.data[p + 3] = 255;
        }
      }
      ctx.putImageData(img, offsetX, offsetY);
    }

    function renderMapsOnCanvas(refs) {
      const payload = refs.mapsPayload;
      const canvas = refs.canvas;
      const ctx = canvas.getContext('2d');

      if (!payload || !payload.tiles || payload.tiles.length === 0) {
        canvas.width = 128;
        canvas.height = 128;
        ctx.fillStyle = '#0d1117';
        ctx.fillRect(0, 0, 128, 128);
        refs.mapCaption.textContent = 'Ожидание карт от сервера...';
        return;
      }

      const tiles = payload.tiles;
      const manualCols = Number(refs.colSelect.value || 0);
      const reverseOrder = refs.reverseCheck.checked;

      let cols;
      let rows;
      const placed = [];

      const hasFrameCoords =
        !manualCols &&
        payload.layout === 'frames' &&
        payload.cols > 0 &&
        payload.rows > 0 &&
        tiles.some((t) => typeof t.col === 'number' && typeof t.row === 'number');

      if (hasFrameCoords) {
        cols = payload.cols;
        rows = payload.rows;
        const unplaced = [];
        for (const t of tiles) {
          if (typeof t.col === 'number' && typeof t.row === 'number') {
            const col = reverseOrder ? cols - 1 - t.col : t.col;
            placed.push({ base64: t.base64, col, row: t.row });
          } else {
            unplaced.push(t);
          }
        }
        if (unplaced.length > 0) {
          const extraRows = Math.ceil(unplaced.length / cols);
          for (let i = 0; i < unplaced.length; i++) {
            placed.push({
              base64: unplaced[i].base64,
              col: i % cols,
              row: rows + Math.floor(i / cols),
            });
          }
          rows += extraRows;
        }
      } else {
        const list = reverseOrder ? [...tiles].reverse() : tiles;
        cols = manualCols > 0 ? manualCols : autoPickCols(list.length);
        rows = Math.ceil(list.length / cols);
        for (let i = 0; i < list.length; i++) {
          placed.push({
            base64: list[i].base64,
            col: i % cols,
            row: Math.floor(i / cols),
          });
        }
      }

      canvas.width = cols * 128;
      canvas.height = rows * 128;
      ctx.fillStyle = '#0d1117';
      ctx.fillRect(0, 0, canvas.width, canvas.height);

      for (const item of placed) {
        paintTile(ctx, item.base64, item.col * 128, item.row * 128);
      }

      const timeStr = payload.updatedAt ? payload.updatedAt.slice(11, 19) + ' UTC' : '';
      const modeLabel = hasFrameCoords ? 'авто-рамки' : 'сетка';
      refs.mapCaption.textContent =
        'Карты: ' + tiles.length + ' шт. (' + cols + '×' + rows + ', ' + modeLabel + ')' +
        (timeStr ? ' · ' + timeStr : '');
    }

    const botCards = new Map();

    function createBotCard(bot) {
      const card = document.createElement('div');
      card.className = 'bot-card';

      const header = document.createElement('div');
      header.className = 'bot-header';

      const titleWrap = document.createElement('div');
      titleWrap.className = 'bot-title';
      const nameEl = document.createElement('strong');
      nameEl.textContent = bot.username;
      const badgeEl = document.createElement('span');
      badgeEl.className = 'badge';
      const serverEl = document.createElement('code');
      titleWrap.append(nameEl, badgeEl, serverEl);

      const btnGroup = document.createElement('div');
      btnGroup.style.display = 'flex';
      btnGroup.style.gap = '8px';
      btnGroup.style.flexWrap = 'wrap';

      const sneakBtn = document.createElement('button');
      sneakBtn.type = 'button';
      sneakBtn.className = 'btn btn-secondary';
      sneakBtn.textContent = 'Шифт: ВКЛ';

      const reconnectBtn = document.createElement('button');
      reconnectBtn.type = 'button';
      reconnectBtn.className = 'btn btn-secondary';
      reconnectBtn.textContent = 'Переподключить';

      btnGroup.append(sneakBtn, reconnectBtn);
      header.append(titleWrap, btnGroup);

      const meta = document.createElement('div');
      meta.className = 'bot-meta';

      const body = document.createElement('div');
      body.className = 'bot-body';

      const mapBox = document.createElement('div');
      mapBox.className = 'map-box';
      const canvas = document.createElement('canvas');
      canvas.width = 128;
      canvas.height = 128;
      canvas.className = 'map-canvas';

      const mapControls = document.createElement('div');
      mapControls.className = 'map-controls';

      const colLabel = document.createElement('label');
      colLabel.textContent = 'Колонок: ';
      const colSelect = document.createElement('select');
      colSelect.className = 'map-select';
      for (const [val, text] of [['0', 'Авто'], ['1', '1'], ['2', '2'], ['3', '3'], ['4', '4'], ['5', '5'], ['6', '6']]) {
        const opt = document.createElement('option');
        opt.value = val;
        opt.textContent = text;
        colSelect.appendChild(opt);
      }
      colLabel.appendChild(colSelect);

      const revLabel = document.createElement('label');
      const reverseCheck = document.createElement('input');
      reverseCheck.type = 'checkbox';
      revLabel.append(reverseCheck, document.createTextNode('Отзеркалить'));

      mapControls.append(colLabel, revLabel);

      const mapCaption = document.createElement('div');
      mapCaption.className = 'map-caption';
      mapBox.append(canvas, mapControls, mapCaption);

      const controlsCol = document.createElement('div');
      controlsCol.className = 'controls-col';

      const form = document.createElement('form');
      form.className = 'chat-form';
      const input = document.createElement('input');
      input.type = 'text';
      input.className = 'chat-input';
      input.placeholder = 'Введите цифры капчи или команду (например /login ...)';
      input.autocomplete = 'off';
      const sendBtn = document.createElement('button');
      sendBtn.type = 'submit';
      sendBtn.className = 'btn';
      sendBtn.textContent = 'Отправить в чат';
      form.append(input, sendBtn);

      const actionMsg = document.createElement('div');
      actionMsg.className = 'action-msg';

      const logBox = document.createElement('pre');
      logBox.className = 'log-box';

      controlsCol.append(form, actionMsg, logBox);
      body.append(mapBox, controlsCol);
      card.append(header, meta, body);

      const refs = {
        card,
        badgeEl,
        serverEl,
        meta,
        canvas,
        colSelect,
        reverseCheck,
        mapCaption,
        logBox,
        sneakBtn,
        isSneaking: Boolean(bot.sneaking),
        lastMapVersion: -1,
        mapsPayload: null,
        fetchingMaps: false,
      };

      colSelect.addEventListener('change', () => renderMapsOnCanvas(refs));
      reverseCheck.addEventListener('change', () => renderMapsOnCanvas(refs));

      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const text = input.value.trim();
        if (!text) return;
        actionMsg.className = 'action-msg';
        actionMsg.textContent = 'Отправка...';
        try {
          const res = await fetch('/api/chat', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ username: bot.username, message: text }),
          });
          const data = await res.json();
          if (res.ok && data.ok) {
            input.value = '';
            actionMsg.textContent = 'Отправлено: ' + text;
            refreshStatus();
          } else {
            actionMsg.className = 'action-msg err';
            actionMsg.textContent = data.error || 'Ошибка отправки';
          }
        } catch (err) {
          actionMsg.className = 'action-msg err';
          actionMsg.textContent = 'Ошибка сети: ' + err.message;
        }
      });

      sneakBtn.addEventListener('click', async () => {
        const nextState = !refs.isSneaking;
        actionMsg.className = 'action-msg';
        actionMsg.textContent = 'Переключение шифта...';
        try {
          const res = await fetch('/api/sneak', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ username: bot.username, enabled: nextState }),
          });
          const data = await res.json();
          if (res.ok && data.ok) {
            actionMsg.textContent = data.sneaking ? 'Шифт включён' : 'Шифт выключен';
            refreshStatus();
          } else {
            actionMsg.className = 'action-msg err';
            actionMsg.textContent = data.error || 'Ошибка';
          }
        } catch (err) {
          actionMsg.className = 'action-msg err';
          actionMsg.textContent = 'Ошибка сети: ' + err.message;
        }
      });

      reconnectBtn.addEventListener('click', async () => {
        actionMsg.className = 'action-msg';
        actionMsg.textContent = 'Переподключение...';
        try {
          const res = await fetch('/api/reconnect', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ username: bot.username }),
          });
          const data = await res.json();
          if (res.ok && data.ok) {
            actionMsg.textContent = 'Запущено переподключение';
            refreshStatus();
          } else {
            actionMsg.className = 'action-msg err';
            actionMsg.textContent = data.error || 'Ошибка';
          }
        } catch (err) {
          actionMsg.className = 'action-msg err';
          actionMsg.textContent = 'Ошибка сети: ' + err.message;
        }
      });

      return refs;
    }

    async function syncBotMaps(username, mapVersion, refs) {
      if (refs.fetchingMaps || refs.lastMapVersion === mapVersion) {
        return;
      }
      refs.fetchingMaps = true;
      try {
        const res = await fetch('/api/maps?username=' + encodeURIComponent(username), {
          cache: 'no-store',
        });
        if (!res.ok) return;
        const payload = await res.json();
        refs.mapsPayload = payload;
        refs.lastMapVersion = payload.version;
        renderMapsOnCanvas(refs);
      } catch {
        // Ignore transient map fetch failures.
      } finally {
        refs.fetchingMaps = false;
      }
    }

    const vpnBar = document.getElementById('vpn-bar');
    const vpnStatusEl = document.getElementById('vpn-status');
    const vpnSelect = document.getElementById('vpn-select');
    const vpnSwitchBtn = document.getElementById('vpn-switch-btn');
    const vpnMsg = document.getElementById('vpn-msg');
    let vpnOptionsKey = '';

    vpnSwitchBtn.addEventListener('click', async () => {
      const idx = Number(vpnSelect.value);
      if (Number.isNaN(idx)) return;
      vpnMsg.className = 'action-msg';
      vpnMsg.textContent = 'Переключение VPN...';
      try {
        const res = await fetch('/api/vpn/switch', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ index: idx }),
        });
        const result = await res.json();
        if (res.ok && result.ok) {
          vpnMsg.textContent = 'Переключено, боты переподключаются';
          refreshStatus();
        } else {
          vpnMsg.className = 'action-msg err';
          vpnMsg.textContent = result.error || 'Ошибка переключения VPN';
        }
      } catch (err) {
        vpnMsg.className = 'action-msg err';
        vpnMsg.textContent = 'Ошибка сети: ' + err.message;
      }
    });

    function applyVpnData(vpn) {
      if (!vpn || !vpn.enabled) {
        vpnBar.classList.remove('visible');
        return;
      }
      vpnBar.classList.add('visible');
      const ok = vpn.status === 'running';
      vpnStatusEl.style.background = ok ? '#123d28' : '#3d3112';
      vpnStatusEl.style.color = ok ? '#5ee39a' : '#f6c756';
      vpnStatusEl.textContent = ok
        ? (vpn.activeNode ? vpn.activeNode.label : 'Активен')
        : (vpn.lastError || vpn.status);

      const nodes = vpn.nodes || [];
      const key = nodes.map((n) => n.index + ':' + n.label).join('|');
      if (key !== vpnOptionsKey) {
        vpnOptionsKey = key;
        vpnSelect.textContent = '';
        for (const n of nodes) {
          const opt = document.createElement('option');
          opt.value = String(n.index);
          opt.textContent = n.label;
          vpnSelect.appendChild(opt);
        }
        if (vpn.activeNode && typeof vpn.activeNode.index === 'number') {
          vpnSelect.value = String(vpn.activeNode.index);
        }
      }
    }

    function applyData(data) {
      document.getElementById('stat-online').textContent = data.online + ' / ' + data.total;
      document.getElementById('stat-uptime').textContent = formatDuration(data.uptimeSeconds);
      applyVpnData(data.vpn);

      const container = document.getElementById('bots-container');
      const bots = data.bots || [];

      for (const bot of bots) {
        let refs = botCards.get(bot.username);
        if (!refs) {
          refs = createBotCard(bot);
          botCards.set(bot.username, refs);
          container.appendChild(refs.card);
          renderMapsOnCanvas(refs);
        }

        const badge = STATUS_BADGES[bot.status] || {
          label: bot.status,
          bg: '#2b303b',
          fg: '#c9d1d9',
        };
        refs.badgeEl.style.background = badge.bg;
        refs.badgeEl.style.color = badge.fg;
        refs.badgeEl.textContent = badge.label;
        refs.serverEl.textContent = bot.server;
        refs.isSneaking = bot.sneaking !== false;
        refs.sneakBtn.textContent = refs.isSneaking ? 'Шифт: ВКЛ' : 'Шифт: ВЫКЛ';
        refs.sneakBtn.style.borderColor = refs.isSneaking ? '#238636' : '#30363d';
        refs.sneakBtn.style.color = refs.isSneaking ? '#5ee39a' : '#c9d1d9';

        const coords = bot.position
          ? bot.position.x + ', ' + bot.position.y + ', ' + bot.position.z
          : '—';
        const since = bot.connectedSince
          ? bot.connectedSince.replace('T', ' ').replace(/\\.\\d+Z$/, ' UTC')
          : '—';

        refs.meta.textContent = '';
        const items = [
          ['Координаты:', coords],
          ['В сети с:', since],
          ['Шифт:', bot.sneaking !== false ? 'ВКЛ' : 'ВЫКЛ'],
          ['Реконнекты:', String(bot.reconnectCount || 0)],
          ['Карт:', String(bot.mapCount || 0)],
          ['Событие:', bot.lastEvent || '—'],
        ];
        if (bot.lastError) {
          items.push(['Ошибка:', bot.lastError]);
        }
        for (const [k, v] of items) {
          const span = document.createElement('span');
          const b = document.createElement('strong');
          b.textContent = k + ' ';
          span.append(b, document.createTextNode(v));
          refs.meta.appendChild(span);
        }

        syncBotMaps(bot.username, bot.mapVersion || 0, refs);

        const nearBottom =
          refs.logBox.scrollHeight - refs.logBox.scrollTop - refs.logBox.clientHeight < 24;
        refs.logBox.textContent = (bot.recentLogs || []).join('\\n') || 'Логов пока нет';
        if (nearBottom) {
          refs.logBox.scrollTop = refs.logBox.scrollHeight;
        }
      }
    }

    async function refreshStatus() {
      try {
        const res = await fetch('/api/status', { cache: 'no-store' });
        if (!res.ok) return;
        const data = await res.json();
        applyData(data);
      } catch {
        // Ignore transient polling failures.
      }
    }

    applyData(${initialJson});
    setInterval(refreshStatus, 2500);
  </script>
</body>
</html>`;
}

function startWebServer(botManager, vpnManager = null) {
  const port = Number(process.env.PORT) || 3000;
  const startedAt = Date.now();

  const server = http.createServer(async (req, res) => {
    const urlObj = new URL(req.url || '/', 'http://localhost');
    const reqPath = urlObj.pathname;
    const uptimeSeconds = Math.floor((Date.now() - startedAt) / 1000);
    const summary = botManager.getSummary();
    const vpn = vpnManager ? vpnManager.getStatus() : null;

    if (req.method === 'GET' && reqPath === '/health') {
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end(
        JSON.stringify({
          status: 'ok',
          uptimeSeconds,
          online: summary.online,
          total: summary.total,
        })
      );
      return;
    }

    if (req.method === 'GET' && reqPath === '/api/status') {
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end(
        JSON.stringify({
          status: 'ok',
          uptimeSeconds,
          vpn,
          ...summary,
        })
      );
      return;
    }

    if (req.method === 'POST' && reqPath === '/api/vpn/switch') {
      if (!vpnManager) {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, error: 'VPN не подключён' }));
        return;
      }
      try {
        const body = await readJsonBody(req);
        const result = await vpnManager.switchNode(Number(body.index));
        if (result.ok) {
          botManager.reconnectAll();
        }
        res.writeHead(result.ok ? 200 : 400, {
          'Content-Type': 'application/json; charset=utf-8',
        });
        res.end(JSON.stringify({ ...result, vpn: vpnManager.getStatus() }));
      } catch (err) {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, error: err.message }));
      }
      return;
    }

    if (req.method === 'GET' && reqPath === '/api/maps') {
      const username = urlObj.searchParams.get('username') || '';
      const payload = botManager.getBotMaps(username);
      if (!payload) {
        res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: `Бот "${username}" не найден` }));
        return;
      }
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end(JSON.stringify(payload));
      return;
    }

    if (req.method === 'POST' && reqPath === '/api/chat') {
      try {
        const body = await readJsonBody(req);
        const result = botManager.sendChat(body.username, body.message);
        res.writeHead(result.ok ? 200 : 400, {
          'Content-Type': 'application/json; charset=utf-8',
        });
        res.end(JSON.stringify(result));
      } catch (err) {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, error: err.message }));
      }
      return;
    }

    if (req.method === 'POST' && reqPath === '/api/sneak') {
      try {
        const body = await readJsonBody(req);
        const result = botManager.setSneak(body.username, body.enabled);
        res.writeHead(result.ok ? 200 : 400, {
          'Content-Type': 'application/json; charset=utf-8',
        });
        res.end(JSON.stringify(result));
      } catch (err) {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, error: err.message }));
      }
      return;
    }

    if (req.method === 'POST' && reqPath === '/api/reconnect') {
      try {
        const body = await readJsonBody(req);
        const result = botManager.reconnectBot(body.username);
        res.writeHead(result.ok ? 200 : 400, {
          'Content-Type': 'application/json; charset=utf-8',
        });
        res.end(JSON.stringify(result));
      } catch (err) {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, error: err.message }));
      }
      return;
    }

    if (req.method === 'GET' && reqPath === '/') {
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end(renderDashboardHtml(summary, uptimeSeconds, vpn));
      return;
    }

    res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error: 'Not found' }));
  });

  server.listen(port, '0.0.0.0', () => {
    console.log(`[web] Status & keep-alive server listening on port ${port}`);
  });

  return server;
}

module.exports = {
  startWebServer,
};
