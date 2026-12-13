const http = require('http');

const STATUS_BADGES = {
  online: { label: 'Онлайн', bg: '#123d28', fg: '#5ee39a' },
  connecting: { label: 'Подключение', bg: '#3d3112', fg: '#f6c756' },
  reconnecting: { label: 'Переподключение', bg: '#3d2512', fg: '#f59f56' },
  starting: { label: 'Запуск', bg: '#262d3d', fg: '#8ab4f8' },
  stopped: { label: 'Остановлен', bg: '#3d161b', fg: '#f47b84' },
};

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatDuration(seconds) {
  const s = Math.max(0, Math.floor(seconds));
  const days = Math.floor(s / 86400);
  const hours = Math.floor((s % 86400) / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  const parts = [];
  if (days > 0) parts.push(`${days}д`);
  if (hours > 0 || days > 0) parts.push(`${hours}ч`);
  if (mins > 0 || hours > 0 || days > 0) parts.push(`${mins}м`);
  parts.push(`${secs}с`);
  return parts.join(' ');
}

function renderDashboardHtml(summary, uptimeSeconds) {
  const rows = summary.bots
    .map((bot) => {
      const badge = STATUS_BADGES[bot.status] || {
        label: bot.status,
        bg: '#2b303b',
        fg: '#c9d1d9',
      };
      const coords = bot.position
        ? `${bot.position.x}, ${bot.position.y}, ${bot.position.z}`
        : '—';
      const since = bot.connectedSince
        ? bot.connectedSince.replace('T', ' ').replace(/\.\d+Z$/, ' UTC')
        : '—';

      return `
        <tr>
          <td><strong>${escapeHtml(bot.username)}</strong></td>
          <td>
            <span class="badge" style="background:${badge.bg};color:${badge.fg};">
              ${escapeHtml(badge.label)}
            </span>
          </td>
          <td><code>${escapeHtml(bot.server)}</code></td>
          <td><code>${escapeHtml(coords)}</code></td>
          <td>${escapeHtml(since)}</td>
          <td>${Number(bot.reconnectCount || 0)}</td>
          <td>
            <div>${escapeHtml(bot.lastEvent || '—')}</div>
            ${bot.lastError ? `<div class="error">${escapeHtml(bot.lastError)}</div>` : ''}
          </td>
        </tr>
      `;
    })
    .join('');

  const logsHtml = summary.bots
    .map((bot) => {
      const lines = (bot.recentLogs || []).map((l) => escapeHtml(l)).join('\n');
      return `<div class="log-card">
        <div class="log-title">${escapeHtml(bot.username)}</div>
        <pre class="log-box">${lines || 'Логов пока нет'}</pre>
      </div>`;
    })
    .join('');

  return `<!DOCTYPE html>
<html lang="ru">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta http-equiv="refresh" content="10" />
  <title>Minecraft Chunk-Loader Bots</title>
  <style>
    :root { color-scheme: dark; }
    body {
      margin: 0;
      padding: 24px;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      background: #0d1117;
      color: #e6edf3;
    }
    .container { max-width: 1120px; margin: 0 auto; }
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
    .table-wrap {
      overflow-x: auto;
      background: #161b22;
      border: 1px solid #30363d;
      border-radius: 10px;
    }
    table { width: 100%; border-collapse: collapse; font-size: 14px; }
    th, td {
      text-align: left;
      padding: 12px 14px;
      border-bottom: 1px solid #21262d;
      vertical-align: top;
    }
    th { color: #8b949e; font-weight: 600; background: #1c2128; }
    tr:last-child td { border-bottom: none; }
    .badge {
      display: inline-block;
      padding: 3px 9px;
      border-radius: 999px;
      font-size: 12px;
      font-weight: 600;
      white-space: nowrap;
    }
    .error { color: #f47b84; font-size: 12px; margin-top: 4px; }
    code {
      background: #0d1117;
      padding: 2px 6px;
      border-radius: 4px;
      font-size: 12px;
    }
    .logs-section { margin-top: 20px; }
    .logs-section h2 { font-size: 16px; margin: 0 0 12px; color: #c9d1d9; }
    .log-card {
      background: #161b22;
      border: 1px solid #30363d;
      border-radius: 10px;
      margin-bottom: 12px;
      overflow: hidden;
    }
    .log-title {
      background: #1c2128;
      padding: 8px 14px;
      font-weight: 600;
      font-size: 13px;
      border-bottom: 1px solid #21262d;
    }
    .log-box {
      margin: 0;
      padding: 12px 14px;
      font-size: 12px;
      line-height: 1.5;
      color: #c9d1d9;
      white-space: pre-wrap;
      word-break: break-word;
      max-height: 260px;
      overflow-y: auto;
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
        <div class="stat">Онлайн: <strong>${summary.online} / ${summary.total}</strong></div>
        <div class="stat">Аптайм: <strong>${escapeHtml(formatDuration(uptimeSeconds))}</strong></div>
      </div>
    </header>

    <div class="table-wrap">
      <table>
        <thead>
          <tr>
            <th>Ник</th>
            <th>Статус</th>
            <th>Сервер</th>
            <th>Координаты</th>
            <th>В сети с</th>
            <th>Реконнекты</th>
            <th>Последнее событие</th>
          </tr>
        </thead>
        <tbody>
          ${rows || '<tr><td colspan="7">Боты не настроены</td></tr>'}
        </tbody>
      </table>
    </div>

    <section class="logs-section">
      <h2>Последние логи</h2>
      ${logsHtml || '<div class="stat">Нет активных ботов</div>'}
    </section>

    <footer>
      <span>Страница обновляется автоматически каждые 10 секунд</span>
      <span>API: <a href="/health">/health</a> | <a href="/api/status">/api/status</a></span>
    </footer>
  </div>
</body>
</html>`;
}

function startWebServer(botManager) {
  const port = Number(process.env.PORT) || 3000;
  const startedAt = Date.now();

  const server = http.createServer((req, res) => {
    const reqPath = (req.url || '/').split('?')[0];
    const uptimeSeconds = Math.floor((Date.now() - startedAt) / 1000);
    const summary = botManager.getSummary();

    if (reqPath === '/health') {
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

    if (reqPath === '/api/status') {
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end(
        JSON.stringify(
          {
            status: 'ok',
            uptimeSeconds,
            ...summary,
          },
          null,
          2
        )
      );
      return;
    }

    if (reqPath === '/') {
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end(renderDashboardHtml(summary, uptimeSeconds));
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
