const assert = require('node:assert/strict');
const { WebSocket } = require('ws');

const LIVE_URL = (
  process.argv[2] ||
  process.env.LIVE_URL ||
  'https://krikbuzzlive-peach.vercel.app'
).replace(/\/+$/, '');

const ADMIN_EMAIL = process.env.ADMIN_EMAIL || 'admin@krikbuzz.live';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'admin123';

const wsBase = LIVE_URL.replace(/^http:/i, 'ws:').replace(/^https:/i, 'wss:');

async function jsonFetch(path, opts = {}) {
  const res = await fetch(`${LIVE_URL}${path}`, opts);
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { raw: text };
  }
  return { status: res.status, data };
}

function connectWs(url, timeoutMs = 10_000) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const timer = setTimeout(() => {
      ws.terminate();
      reject(new Error(`WS connect timeout: ${url}`));
    }, timeoutMs);
    ws.once('open', () => {
      clearTimeout(timer);
      resolve(ws);
    });
    ws.once('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

async function run() {
  console.log(`[test:live] Verifying ${LIVE_URL}`);

  // 1. Health
  const health = await jsonFetch('/api/health');
  assert.equal(health.status, 200, `health HTTP ${health.status}`);
  assert.equal(health.data.status, 'ok');
  console.log('[OK] /api/health:', JSON.stringify(health.data));

  // 2. Auth signup + login (fan & admin)
  const testEmail = `live-verify-${Date.now()}@example.com`;
  const signup = await jsonFetch('/api/auth/signup', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      email: testEmail,
      password: 'password123',
      name: 'Live Verify Fan',
      role: 'admin',
    }),
  });
  assert.equal(signup.status, 201, `signup HTTP ${signup.status}`);
  assert.equal(signup.data.user.role, 'fan');
  const fanToken = signup.data.token;
  const fanId = signup.data.user.id;

  const adminLogin = await jsonFetch('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }),
  });
  assert.equal(adminLogin.status, 200, `admin login HTTP ${adminLogin.status}`);
  assert.equal(adminLogin.data.user.role, 'admin');
  const adminToken = adminLogin.data.token;
  console.log('[OK] Auth signup/login & server-side role enforcement');

  try {
    // 3. Simulate role guards
    const simUnauth = await jsonFetch('/api/matches/demo/simulate', { method: 'POST' });
    assert.equal(simUnauth.status, 401);
    const simFan = await jsonFetch('/api/matches/demo/simulate', {
      method: 'POST',
      headers: { Authorization: `Bearer ${fanToken}` },
    });
    assert.equal(simFan.status, 403);
    console.log('[OK] /simulate guards (401 unauth, 403 fan)');

    // 4. Matches & balls?since=
    const matches = await jsonFetch('/api/matches');
    assert.equal(matches.status, 200);
    const demo = matches.data.matches.find((m) => m.id === 'demo');
    assert.ok(demo, 'demo match missing');
    const currentSeq = demo.lastSeq || 0;
    const replaySince = Math.max(0, currentSeq - 3);
    const balls = await jsonFetch(`/api/matches/demo/balls?since=${replaySince}`);
    assert.equal(balls.status, 200);
    for (let i = 1; i < balls.data.balls.length; i += 1) {
      assert.ok(balls.data.balls[i].seq > balls.data.balls[i - 1].seq, 'balls not strictly ascending');
    }
    console.log(`[OK] /matches & /balls?since=${replaySince} (lastSeq=${currentSeq})`);

    // 5. Predictions locking & deduplication
    const lockedOver = Math.max(1, demo.startedOver || 1);
    if (demo.startedOver >= 1) {
      const locked = await jsonFetch('/api/matches/demo/predictions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${fanToken}` },
        body: JSON.stringify({ innings: demo.currentInnings, over: lockedOver, bucket: '6-10' }),
      });
      assert.equal(locked.status, 409, `expected 409 on locked over, got ${locked.status}`);
    }
    const openOver = Math.min(demo.oversLimit, (demo.startedOver || 0) + 2);
    if (openOver > (demo.startedOver || 0)) {
      const p1 = await jsonFetch('/api/matches/demo/predictions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${fanToken}` },
        body: JSON.stringify({ innings: demo.currentInnings, over: openOver, bucket: '6-10' }),
      });
      assert.equal(p1.status, 201, `prediction HTTP ${p1.status}`);
      const pDup = await jsonFetch('/api/matches/demo/predictions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${fanToken}` },
        body: JSON.stringify({ innings: demo.currentInnings, over: openOver, bucket: '0-5' }),
      });
      assert.equal(pDup.status, 409, `expected 409 on duplicate prediction, got ${pDup.status}`);
    }
    const lb = await jsonFetch('/api/matches/demo/leaderboard');
    assert.equal(lb.status, 200);
    assert.ok(Array.isArray(lb.data.leaderboard));
    console.log('[OK] Predictions lock/dedup & leaderboard');

    // 6. Chat AI moderation (422) & rate limit (429)
    const abuse = await jsonFetch('/api/matches/demo/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${fanToken}` },
      body: JSON.stringify({ text: 'You are an asshole!' }),
    });
    assert.equal(abuse.status, 422, `expected 422 abuse block, got ${abuse.status}`);

    for (let i = 1; i <= 5; i += 1) {
      const ok = await jsonFetch('/api/matches/demo/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${fanToken}` },
        body: JSON.stringify({ text: `Live verify cheer #${i}` }),
      });
      assert.equal(ok.status, 201, `chat #${i} HTTP ${ok.status}`);
    }
    const rl = await jsonFetch('/api/matches/demo/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${fanToken}` },
      body: JSON.stringify({ text: 'Rate limit probe #6' }),
    });
    assert.equal(rl.status, 429, `expected 429 rate limit, got ${rl.status}`);
    console.log('[OK] Chat moderation (422) & rate limit (429)');

    // 7. Ask the Match grounded answer & refusal
    const askTop = await jsonFetch('/api/matches/demo/ask', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ question: 'Who is the top scorer?' }),
    });
    assert.equal(askTop.status, 200);
    assert.ok(askTop.data.answer && askTop.data.answer.length > 5);

    const askWeather = await jsonFetch('/api/matches/demo/ask', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ question: 'What is the stadium weather forecast tomorrow?' }),
    });
    assert.equal(askWeather.status, 200);
    assert.match(askWeather.data.answer, /cannot answer/i);
    console.log('[OK] Ask the Match grounded answer & refusal');

    // 8. 50 concurrent WebSocket clients fan-out (< 1000ms)
    const CLIENT_COUNT = 50;
    const latestBeforeWs = (await jsonFetch('/api/matches/demo')).data.match.lastSeq;
    const clients = [];
    for (let start = 0; start < CLIENT_COUNT; start += 10) {
      const batch = await Promise.all(
        Array.from({ length: Math.min(10, CLIENT_COUNT - start) }, () =>
          connectWs(`${wsBase}/ws?matchId=demo&since=${latestBeforeWs}`)
        )
      );
      clients.push(...batch);
      if (start + 10 < CLIENT_COUNT) {
        await new Promise((r) => setTimeout(r, 80));
      }
    }
    console.log(`[OK] Connected ${clients.length} concurrent WS clients`);

    const latestSeqSeen = new Array(CLIENT_COUNT).fill(latestBeforeWs);
    let targetSeq = 0;
    let sentAt = 0;
    const receivedByClient = Array.from({ length: CLIENT_COUNT }, () => new Map());
    const waiters = new Array(CLIENT_COUNT);

    const waitBall = Promise.all(
      clients.map((ws, idx) => {
        return new Promise((resolve, reject) => {
          const timer = setTimeout(() => {
            const seen = [...receivedByClient[idx].keys()];
            reject(
              new Error(
                `WS client #${idx} timed out (>5000ms) waiting for seq=${targetSeq} (seen=${JSON.stringify(seen)})`
              )
            );
          }, 5000);
          let done = false;
          const finish = (ts) => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            ws.off('message', handler);
            resolve(ts);
          };
          waiters[idx] = {
            checkTarget: () => {
              if (targetSeq && receivedByClient[idx].has(targetSeq)) {
                finish(receivedByClient[idx].get(targetSeq));
              }
            },
          };
          const handler = (raw) => {
            const msg = JSON.parse(raw.toString());
            if (msg.type === 'ball') {
              const now = Date.now();
              latestSeqSeen[idx] = Math.max(latestSeqSeen[idx], msg.seq);
              if (!receivedByClient[idx].has(msg.seq)) {
                receivedByClient[idx].set(msg.seq, now);
              }
              if (targetSeq && msg.seq === targetSeq) {
                finish(receivedByClient[idx].get(targetSeq));
              }
            }
          };
          ws.on('message', handler);
        });
      })
    );

    sentAt = Date.now();
    const simOk = await jsonFetch('/api/matches/demo/simulate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ batRuns: 4, extraType: null, isWicket: false }),
    });
    assert.equal(simOk.status, 201, `admin simulate HTTP ${simOk.status}`);
    targetSeq = simOk.data.ball.seq;
    // Resolve any clients that already received targetSeq before the HTTP POST response returned
    for (let i = 0; i < CLIENT_COUNT; i += 1) {
      waiters[i].checkTarget();
    }

    const receivedAt = await waitBall;
    const firstMs = Math.min(...receivedAt);
    const lastMs = Math.max(...receivedAt);
    const spreadMs = lastMs - firstMs;
    const rttLatencies = receivedAt.map((t) => t - sentAt);
    const avgRttMs = (rttLatencies.reduce((a, b) => a + b, 0) / rttLatencies.length).toFixed(1);
    const maxRttMs = Math.max(...rttLatencies);
    console.log(
      `[OK] 50/50 WS fan-out for seq=${targetSeq}: fanOutSpread=${spreadMs}ms (budget <1000ms), rttAvg=${avgRttMs}ms, rttMax=${maxRttMs}ms`
    );
    assert.ok(spreadMs < 1000, `WS fan-out spread ${spreadMs}ms exceeded 1000ms`);

    // 9. Reconnect replay test: disconnect 10 clients for 8 seconds, verify gapless ordered replay
    const dropCount = 10;
    const droppedSince = [];
    for (let i = 0; i < dropCount; i += 1) {
      droppedSince.push(targetSeq);
      clients[i].close();
    }
    console.log('[INFO] Disconnected 10 clients for 8s to test autonomous ticking + replay...');
    await new Promise((resolve) => setTimeout(resolve, 8000));

    const expectedBallsRes = await jsonFetch(`/api/matches/demo/balls?since=${targetSeq}`);
    const expectedSeqs = expectedBallsRes.data.balls.map((b) => b.seq);
    assert.ok(expectedSeqs.length >= 2, `expected >= 2 balls in 8s, got ${expectedSeqs.length}`);

    const reconnected = await Promise.all(
      Array.from({ length: dropCount }, (_, i) => {
        return new Promise((resolve, reject) => {
          const received = [];
          const ws = new WebSocket(`${wsBase}/ws?matchId=demo&since=${droppedSince[i]}`);
          const timer = setTimeout(() => {
            ws.close();
            resolve(received);
          }, 3000);
          ws.on('message', (raw) => {
            const msg = JSON.parse(raw.toString());
            if (msg.type === 'ball') {
              received.push(msg.seq);
            }
          });
          ws.once('error', (err) => {
            clearTimeout(timer);
            reject(err);
          });
        });
      })
    );

    for (let i = 0; i < dropCount; i += 1) {
      const seqs = reconnected[i];
      const unique = new Set(seqs);
      assert.equal(unique.size, seqs.length, `client #${i} received duplicate seqs: ${seqs}`);
      for (let j = 1; j < seqs.length; j += 1) {
        assert.ok(seqs[j] > seqs[j - 1], `client #${i} out-of-order seqs: ${seqs}`);
      }
      for (const exp of expectedSeqs) {
        assert.ok(seqs.includes(exp), `client #${i} missed seq=${exp} (got ${seqs})`);
      }
    }
    console.log(`[OK] Reconnect replay verified for 10/10 clients (replayed >= ${expectedSeqs.length} balls, 0 gaps, 0 dupes)`);

    for (let i = dropCount; i < clients.length; i += 1) {
      clients[i].close();
    }
  } finally {
    // Cleanup temporary test user & cascaded chat/predictions
    await jsonFetch(`/api/admin/users/${fanId}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${adminToken}` },
    }).catch(() => {});
  }

  console.log('[PASS] All live verification checks succeeded!');
}

run().catch((err) => {
  console.error('[FAIL]', err);
  process.exit(1);
});
