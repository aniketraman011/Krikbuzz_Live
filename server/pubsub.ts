import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import type { PubSub, PubSubEvent } from './types';

function resolveRedisUrl(explicitUrl?: string): string {
  return (
    explicitUrl ||
    process.env.REDIS_URL ||
    process.env.KRIKBUZZ_LIVE_REDIS_REDIS_URL ||
    process.env.KRIKBUZZ_LIVE_REDIS_KV_URL ||
    process.env.KV_URL ||
    ''
  ).trim();
}

export function createPubSub(redisUrl?: string): PubSub {
  const emitter = new EventEmitter();
  emitter.setMaxListeners(100);
  const instanceId = crypto.randomUUID();
  const cleanUrl = resolveRedisUrl(redisUrl);

  if (cleanUrl) {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const Redis = require('ioredis');
    const useTls = cleanUrl.startsWith('rediss://');

    const baseOptions = {
      lazyConnect: false,
      maxRetriesPerRequest: 2,
      enableOfflineQueue: false,
      retryStrategy(times: number) {
        return Math.min(times * 250, 3000);
      },
      ...(useTls ? { tls: { rejectUnauthorized: false } } : {}),
    };

    const pub = new Redis(cleanUrl, baseOptions);
    const sub = new Redis(cleanUrl, baseOptions);
    const channelName = 'krikbuzz:events';

    let pubReady = false;
    let subReady = false;

    const seenEventIds = new Set<string>();
    const seenQueue: string[] = [];
    const MAX_SEEN = 500;

    function markSeen(id?: string): boolean {
      if (!id) return false;
      if (seenEventIds.has(id)) return true;
      seenEventIds.add(id);
      seenQueue.push(id);
      if (seenQueue.length > MAX_SEEN) {
        const old = seenQueue.shift();
        if (old) seenEventIds.delete(old);
      }
      return false;
    }

    pub.on('ready', () => {
      pubReady = true;
    });
    pub.on('close', () => {
      pubReady = false;
    });
    pub.on('error', (err: Error) => {
      console.error('[PubSub] Redis pub error:', err.message);
    });

    sub.on('ready', () => {
      subReady = true;
      sub.subscribe(channelName).catch((err: Error) => {
        console.error('[PubSub] Redis subscribe error:', err.message);
      });
    });
    sub.on('close', () => {
      subReady = false;
    });
    sub.on('error', (err: Error) => {
      console.error('[PubSub] Redis sub error:', err.message);
    });

    sub.on('message', (_chan: string, message: string) => {
      try {
        const parsed = JSON.parse(message) as PubSubEvent;
        if (markSeen(parsed.eventId)) return;
        emitter.emit('event', parsed);
      } catch (err) {
        console.error('[PubSub] Failed to parse Redis message:', (err as Error).message);
      }
    });

    return {
      mode: 'redis',
      instanceId,
      getStatus() {
        return pubReady && subReady ? 'connected' : 'connecting';
      },
      publish(event: PubSubEvent) {
        const envelope: PubSubEvent = {
          ...event,
          originInstanceId: event.originInstanceId || instanceId,
          eventId: event.eventId || crypto.randomUUID(),
        };

        // Use pure Redis echo when both clients are ready so local sockets never get duplicates
        if (pubReady && subReady) {
          pub.publish(channelName, JSON.stringify(envelope)).catch((err: Error) => {
            console.error('[PubSub] Redis publish error:', err.message);
            if (!markSeen(envelope.eventId)) {
              emitter.emit('event', envelope);
            }
          });
          return;
        }

        // Graceful fallback while Redis is reconnecting
        if (!markSeen(envelope.eventId)) {
          emitter.emit('event', envelope);
        }
      },
      subscribe(handler: (event: PubSubEvent) => void) {
        emitter.on('event', handler);
        return () => {
          emitter.off('event', handler);
        };
      },
      async acquireLock(key: string, ttlMs: number): Promise<boolean | null> {
        if (!pubReady) return null;
        try {
          const res = await pub.set(key, instanceId, 'PX', ttlMs, 'NX');
          return res === 'OK';
        } catch (err) {
          console.error('[PubSub] Redis lock error:', (err as Error).message);
          return null;
        }
      },
      async isRateLimited(key: string, max: number, windowMs: number): Promise<boolean | null> {
        if (!pubReady) return null;
        try {
          const now = Date.now();
          const minScore = now - windowMs;
          await pub.zremrangebyscore(key, '-inf', minScore);
          const count = Number(await pub.zcard(key));
          return count >= max;
        } catch (err) {
          console.error('[PubSub] Redis rate-limit check error:', (err as Error).message);
          return null;
        }
      },
      async recordRateHit(key: string, windowMs: number): Promise<void> {
        if (!pubReady) return;
        try {
          const now = Date.now();
          const member = `${now}:${crypto.randomUUID()}`;
          const pipe = pub.multi();
          pipe.zremrangebyscore(key, '-inf', now - windowMs);
          pipe.zadd(key, now, member);
          pipe.pexpire(key, windowMs + 1000);
          await pipe.exec();
        } catch (err) {
          console.error('[PubSub] Redis rate-limit write error:', (err as Error).message);
        }
      },
      async close() {
        await Promise.allSettled([pub.quit(), sub.quit()]);
      },
    };
  }

  return {
    mode: 'memory',
    instanceId,
    getStatus() {
      return 'disabled';
    },
    publish(event: PubSubEvent) {
      emitter.emit('event', {
        ...event,
        originInstanceId: event.originInstanceId || instanceId,
        eventId: event.eventId || crypto.randomUUID(),
      });
    },
    subscribe(handler: (event: PubSubEvent) => void) {
      emitter.on('event', handler);
      return () => {
        emitter.off('event', handler);
      };
    },
    async acquireLock() {
      return null;
    },
    async isRateLimited() {
      return null;
    },
    async recordRateHit() {},
    async close() {},
  };
}
