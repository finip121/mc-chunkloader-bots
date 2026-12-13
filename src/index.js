const { loadConfig } = require('./config');
const { BotManager } = require('./botManager');
const { startWebServer } = require('./webServer');

process.on('uncaughtException', (err) => {
  console.error('[process] Uncaught exception:', err);
});

process.on('unhandledRejection', (reason) => {
  console.error('[process] Unhandled rejection:', reason);
});

function main() {
  const config = loadConfig();
  console.log(
    `[main] Loaded ${config.bots.length} bot(s) from ${config.source} (stagger: ${config.staggerDelayMs}ms)`
  );

  const botManager = new BotManager(config);
  const server = startWebServer(botManager);

  botManager.startAll().catch((err) => {
    console.error('[main] Failed to start bots:', err);
  });

  let shuttingDown = false;
  const shutdown = (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[main] Received ${signal}, shutting down bots...`);
    botManager.stopAll();
    server.close(() => {
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 5000).unref();
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

main();
