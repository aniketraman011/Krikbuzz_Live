const { EventEmitter } = require('node:events');

function createPubSub(redisUrl = process.env.REDIS_URL) {
  const emitter = new EventEmitter();
  emitter.setMaxListeners(100);

  if (redisUrl && redisUrl.trim()) {
    const Redis = require('ioredis');
    const pub = new Redis(redisUrl.trim());
    const sub = new Redis(redisUrl.trim());
    const channelName = 'krikbuzz:events';

    sub.subscribe(channelName).catch((err) => {
      console.error('[PubSub] Redis subscribe error:', err.message);
    });

    sub.on('message', (_chan, message) => {
      try {
        const parsed = JSON.parse(message);
        emitter.emit('event', parsed);
      } catch (err) {
        console.error('[PubSub] Failed to parse Redis message:', err.message);
      }
    });

    return {
      mode: 'redis',
      publish(event) {
        pub.publish(channelName, JSON.stringify(event)).catch((err) => {
          console.error('[PubSub] Redis publish error:', err.message);
        });
      },
      subscribe(handler) {
        emitter.on('event', handler);
        return () => emitter.off('event', handler);
      },
      async close() {
        await Promise.allSettled([pub.quit(), sub.quit()]);
      },
    };
  }

  return {
    mode: 'memory',
    publish(event) {
      emitter.emit('event', event);
    },
    subscribe(handler) {
      emitter.on('event', handler);
      return () => emitter.off('event', handler);
    },
    async close() {},
  };
}

module.exports = { createPubSub };
