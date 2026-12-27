import type { Request, Response } from 'express';
import { createServerApp } from '../server/app';
import { createMongoStore } from '../server/mongo';

const globalForApp = globalThis as typeof globalThis & {
  __krikbuzzAppPromise?: Promise<ReturnType<typeof createServerApp>['app']>;
};

async function getApp() {
  if (!globalForApp.__krikbuzzAppPromise) {
    globalForApp.__krikbuzzAppPromise = (async () => {
      const mongoUri = (process.env.MONGODB_URI || '').trim();
      if (!mongoUri) {
        throw new Error(
          'MONGODB_URI environment variable is not set on Vercel. Add it under Project Settings -> Environment Variables.'
        );
      }
      const store = await createMongoStore(mongoUri, process.env.MONGODB_DB_NAME);
      const { app } = createServerApp({
        store,
        serverlessAutoTick: true,
        skipStatic: true,
      });
      return app;
    })().catch((err) => {
      // Allow retry on next invocation if initial MongoDB connect failed
      globalForApp.__krikbuzzAppPromise = undefined;
      throw err;
    });
  }
  return globalForApp.__krikbuzzAppPromise;
}

export default async function handler(req: Request, res: Response) {
  try {
    const app = await getApp();
    return app(req, res);
  } catch (err) {
    console.error('[Vercel API] Init error:', (err as Error).message);
    return res.status(500).json({ error: (err as Error).message || 'Server initialization failed' });
  }
}
