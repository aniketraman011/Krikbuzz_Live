import http from 'node:http';
import { createServerApp } from '../server/app';
import { createMongoStore } from '../server/mongo';

const globalForServer = globalThis as typeof globalThis & {
  __krikbuzzCtxPromise?: Promise<ReturnType<typeof createServerApp>>;
  __krikbuzzHttpServer?: http.Server;
};

async function getCtx() {
  if (!globalForServer.__krikbuzzCtxPromise) {
    globalForServer.__krikbuzzCtxPromise = (async () => {
      const mongoUri = (process.env.MONGODB_URI || '').trim();
      if (!mongoUri) {
        throw new Error(
          'MONGODB_URI environment variable is not set on Vercel. Add it under Project Settings -> Environment Variables.'
        );
      }
      const store = await createMongoStore(mongoUri, process.env.MONGODB_DB_NAME);
      const ctx = createServerApp({
        store,
        enableAutoTicker: true,
        skipStatic: true,
        noServer: true,
      });
      ctx.touchTicker();
      return ctx;
    })().catch((err) => {
      globalForServer.__krikbuzzCtxPromise = undefined;
      throw err;
    });
  }
  return globalForServer.__krikbuzzCtxPromise;
}

function getOrCreateServer(): http.Server {
  if (globalForServer.__krikbuzzHttpServer) {
    return globalForServer.__krikbuzzHttpServer;
  }

  const server = http.createServer(async (req, res) => {
    try {
      const ctx = await getCtx();
      ctx.app(req, res);
    } catch (err) {
      console.error('[Vercel HTTP] Init error:', (err as Error).message);
      res.statusCode = 500;
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify({ error: (err as Error).message || 'Server initialization failed' })
      );
    }
  });

  server.on('upgrade', async (req, socket, head) => {
    try {
      const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
      if (url.pathname !== '/ws') {
        socket.destroy();
        return;
      }
      const ctx = await getCtx();
      ctx.wss.handleUpgrade(req, socket, head, (ws) => {
        ctx.wss.emit('connection', ws, req);
      });
    } catch (err) {
      console.error('[Vercel WS Upgrade] Error:', (err as Error).message);
      socket.destroy();
    }
  });

  globalForServer.__krikbuzzHttpServer = server;
  return server;
}

export default getOrCreateServer();
