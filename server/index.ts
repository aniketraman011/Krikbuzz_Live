import 'dotenv/config';
import { createServerApp } from './app';
import { createMongoStore } from './mongo';
import { createSqliteStore } from './sqliteStore';
import type { Store } from './types';

const PORT = Number(process.env.PORT || 3001);
const SIMULATOR_INTERVAL_MS = Math.min(
  3000,
  Math.max(500, Number(process.env.SIMULATOR_INTERVAL_MS || 2500))
);

let simTimer: NodeJS.Timeout | null = null;
let appCtx: ReturnType<typeof createServerApp> | null = null;

async function start(): Promise<void> {
  let store: Store;
  const mongoUri = (process.env.MONGODB_URI || '').trim();

  if (mongoUri) {
    try {
      store = await createMongoStore(mongoUri, process.env.MONGODB_DB_NAME);
      console.log(`[Krikbuzz Live] Connected to MongoDB (db: ${store.dbName})`);
    } catch (err) {
      console.error(`[Krikbuzz Live] MongoDB connection failed: ${(err as Error).message}`);
      console.error(
        '[Krikbuzz Live] Falling back to SQLite storage until MongoDB credentials are fixed.'
      );
      store = createSqliteStore();
    }
  } else {
    store = createSqliteStore();
  }

  appCtx = createServerApp({ store });
  const { server, emitBall, pubsub } = appCtx;

  let emitting = false;
  let lastSimErrorAt = 0;

  server.listen(PORT, () => {
    console.log(
      `[Krikbuzz Live] Server listening on http://localhost:${PORT} (db: ${store.mode}, pubsub: ${pubsub.mode})`
    );

    simTimer = setInterval(async () => {
      if (emitting) return;
      emitting = true;
      try {
        const demo = await store.getMatch('demo');
        if (demo && demo.status === 'live') {
          await emitBall('demo');
        }
      } catch (err) {
        const now = Date.now();
        if (now - lastSimErrorAt > 15_000) {
          lastSimErrorAt = now;
          console.error('[Simulator] Error emitting ball:', (err as Error).message);
        }
      } finally {
        emitting = false;
      }
    }, SIMULATOR_INTERVAL_MS);
  });
}

async function shutdown(): Promise<void> {
  if (simTimer) clearInterval(simTimer);
  if (appCtx) await appCtx.close();
  process.exit(0);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

start().catch((err) => {
  console.error('[Krikbuzz Live] Fatal startup error:', err);
  process.exit(1);
});
