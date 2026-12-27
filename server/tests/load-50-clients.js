const assert = require('node:assert/strict');
const { WebSocket } = require('ws');
const { createServerApp } = require('../../dist-server/server/app');
const { createSqliteStore } = require('../../dist-server/server/sqliteStore');

async function runLoadTest() {
  const ctx = createServerApp({ store: createSqliteStore(':memory:'), disableAsyncAI: true });
  await new Promise((resolve) => ctx.server.listen(0, '127.0.0.1', resolve));
  const { port } = ctx.server.address();
  const wsUrl = `ws://127.0.0.1:${port}/ws?matchId=demo`;

  const CLIENT_COUNT = 50;
  const clients = [];

  await Promise.all(
    Array.from({ length: CLIENT_COUNT }, () => {
      return new Promise((resolve, reject) => {
        const ws = new WebSocket(wsUrl);
        ws.once('open', () => {
          clients.push(ws);
          resolve();
        });
        ws.once('error', reject);
      });
    })
  );

  let sentAt = 0;
  const latencies = [];

  const allReceived = Promise.all(
    clients.map((ws) => {
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Client timed out (>1000ms)')), 1000);
        ws.on('message', (raw) => {
          const msg = JSON.parse(raw.toString());
          if (msg.type === 'ball') {
            latencies.push(Date.now() - sentAt);
            clearTimeout(timer);
            resolve();
          }
        });
      });
    })
  );

  sentAt = Date.now();
  await ctx.emitBall('demo', { batRuns: 4, extraType: null, isWicket: false });

  await allReceived;

  const maxLatency = Math.max(...latencies);
  const avgLatency = (latencies.reduce((a, b) => a + b, 0) / latencies.length).toFixed(2);
  console.log(
    `[Load Test] 50/50 clients received ball! avg=${avgLatency}ms, max=${maxLatency}ms (budget: <1000ms)`
  );
  assert.ok(maxLatency < 1000, `Expected max latency < 1000ms, got ${maxLatency}ms`);

  for (const ws of clients) ws.close();
  await ctx.close();
}

runLoadTest().catch((err) => {
  console.error(err);
  process.exit(1);
});
