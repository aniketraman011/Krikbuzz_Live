import { EventEmitter } from 'node:events';
import type { PubSub, PubSubEvent } from './types';

export function createPubSub(redisUrl: string = process.env.REDIS_URL || ''): PubSub {
  const emitter = new EventEmitter();
  emitter.setMaxListeners(100);

  if (redisUrl && redisUrl.trim()) {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const Redis = require('ioredis');
    const pub = new Redis(redisUrl.trim());
    const sub = new Redis(redisUrl.trim());
    const channelName = 'krikbuzz:events';

    sub.subscribe(channelName).catch((err: Error) => {
      console.error('[PubSub] Redis subscribe error:', err.message);
    });

    sub.on('message', (_chan: string, message: string) => {
      try {
        const parsed = JSON.parse(message) as PubSubEvent;
        emitter.emit('event', parsed);
      } catch (err) {
        console.error('[PubSub] Failed to parse Redis message:', (err as Error).message);
      }
    });

    return {
      mode: 'redis',
      publish(event: PubSubEvent) {
        pub.publish(channelName, JSON.stringify(event)).catch((err: Error) => {
          console.error('[PubSub] Redis publish error:', err.message);
        });
      },
      subscribe(handler: (event: PubSubEvent) => void) {
        emitter.on('event', handler);
        return () => {
          emitter.off('event', handler);
        };
      },
      async close() {
        await Promise.allSettled([pub.quit(), sub.quit()]);
      },
    };
  }

  return {
    mode: 'memory',
    publish(event: PubSubEvent) {
      emitter.emit('event', event);
    },
    subscribe(handler: (event: PubSubEvent) => void) {
      emitter.on('event', handler);
      return () => {
        emitter.off('event', handler);
      };
    },
    async close() {},
  };
}
