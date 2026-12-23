require('dotenv').config();
const { createServerApp } = require('./app');

const PORT = Number(process.env.PORT || 3001);
const SIMULATOR_INTERVAL_MS = Math.min(
  3000,
  Math.max(500, Number(process.env.SIMULATOR_INTERVAL_MS || 2500))
);

const { server, emitBall, pubsub } = createServerApp();

let simTimer = null;

server.listen(PORT, () => {
  console.log(`[Krikbuzz Live] Server listening on http://localhost:${PORT} (pubsub: ${pubsub.mode})`);

  // Always-live demo match simulator: at least one ball every 3 seconds, looping forever
  simTimer = setInterval(() => {
    try {
      emitBall('demo');
    } catch (err) {
      console.error('[Simulator] Error emitting ball:', err.message);
    }
  }, SIMULATOR_INTERVAL_MS);
});

async function shutdown() {
  if (simTimer) clearInterval(simTimer);
  process.exit(0);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
