const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { WebSocket } = require('ws');
const { createServerApp } = require('../app');
const { scorePredictionBucket, getBucketForRuns } = require('../cricket');

describe('Krikbuzz Live Contract & Unit Tests', () => {
  let ctx;
  let baseUrl;
  let wsBaseUrl;
  let fanToken;
  let adminToken;

  before(async () => {
    ctx = createServerApp({ dbPath: ':memory:', disableAsyncAI: true });
    await new Promise((resolve) => {
      ctx.server.listen(0, '127.0.0.1', () => {
        const { port } = ctx.server.address();
        baseUrl = `http://127.0.0.1:${port}`;
        wsBaseUrl = `ws://127.0.0.1:${port}`;
        resolve();
      });
    });
  });

  after(async () => {
    await ctx.close();
  });

  it('GET /api/health returns { status: "ok" }', async () => {
    const res = await fetch(`${baseUrl}/api/health`);
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.status, 'ok');
  });

  it('Auth signup enforces fan role and login works for fan & seeded admin', async () => {
    const signupRes = await fetch(`${baseUrl}/api/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'fan1@example.com',
        password: 'password123',
        name: 'Virat Fan',
        role: 'admin', // Attempted escalation must be ignored
      }),
    });
    assert.equal(signupRes.status, 201);
    const signupData = await signupRes.json();
    assert.ok(signupData.token);
    assert.equal(signupData.user.role, 'fan');
    fanToken = signupData.token;

    const adminLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin@krikbuzz.live', password: 'admin123' }),
    });
    assert.equal(adminLogin.status, 200);
    const adminData = await adminLogin.json();
    assert.equal(adminData.user.role, 'admin');
    adminToken = adminData.token;
  });

  it('POST /api/matches/demo/simulate is admin-only', async () => {
    const unauth = await fetch(`${baseUrl}/api/matches/demo/simulate`, { method: 'POST' });
    assert.equal(unauth.status, 401);

    const asFan = await fetch(`${baseUrl}/api/matches/demo/simulate`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${fanToken}` },
    });
    assert.equal(asFan.status, 403);
  });

  it('Tracks legal balls for overs and replays missed balls via REST & WS since=<seq>', async () => {
    // Emit 3 balls: 1 legal (4 runs), 1 wide (1 run, illegal), 1 legal (6 runs)
    const b1 = await fetch(`${baseUrl}/api/matches/demo/simulate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ batRuns: 4, extraType: null, isWicket: false }),
    });
    assert.equal(b1.status, 201);

    const b2 = await fetch(`${baseUrl}/api/matches/demo/simulate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ extraType: 'wide', batRuns: 0, extraRuns: 1, isWicket: false }),
    });
    assert.equal(b2.status, 201);

    const b3 = await fetch(`${baseUrl}/api/matches/demo/simulate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ batRuns: 6, extraType: null, isWicket: false }),
    });
    assert.equal(b3.status, 201);
    const b3Data = await b3.json();
    assert.equal(b3Data.match.overs, '0.2'); // Wide did not count as legal ball
    assert.equal(b3Data.match.runs, 11);

    // REST replay since=1 -> should return seq 2 and 3
    const ballsRes = await fetch(`${baseUrl}/api/matches/demo/balls?since=1`);
    const ballsData = await ballsRes.json();
    assert.deepEqual(
      ballsData.balls.map((b) => b.seq),
      [2, 3]
    );

    // WS reconnect replay since=1 + live ball 4
    const received = [];
    await new Promise((resolve, reject) => {
      const ws = new WebSocket(`${wsBaseUrl}/ws?matchId=demo&since=1`);
      const timer = setTimeout(() => {
        ws.close();
        reject(new Error('WS timeout'));
      }, 4000);

      ws.on('message', async (raw) => {
        const msg = JSON.parse(raw.toString());
        if (msg.type === 'ball') {
          received.push(msg.seq);
          if (received.length === 2) {
            // Now emit live ball 4
            await fetch(`${baseUrl}/api/matches/demo/simulate`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
              body: JSON.stringify({ batRuns: 1, extraType: null, isWicket: false }),
            });
          }
          if (received.length === 3) {
            clearTimeout(timer);
            ws.close();
            resolve();
          }
        }
      });
    });

    assert.deepEqual(received, [2, 3, 4]);
  });

  it('Predictions lock on started overs, prevent duplicates, and score accurately', async () => {
    // Unit check for bucket & scoring
    assert.equal(getBucketForRuns(4), '0-5');
    assert.equal(getBucketForRuns(8), '6-10');
    assert.equal(getBucketForRuns(15), '11+');
    assert.equal(scorePredictionBucket('6-10', '6-10'), 10);
    assert.equal(scorePredictionBucket('0-5', '6-10'), 3);
    assert.equal(scorePredictionBucket('0-5', '11+'), 0);

    // Over 1 has already started (seq 1..4), so predicting over 1 must return 409
    const lockedRes = await fetch(`${baseUrl}/api/matches/demo/predictions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${fanToken}` },
      body: JSON.stringify({ innings: 1, over: 1, bucket: '6-10' }),
    });
    assert.equal(lockedRes.status, 409);

    // Over 2 has not started -> allowed
    const okRes = await fetch(`${baseUrl}/api/matches/demo/predictions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${fanToken}` },
      body: JSON.stringify({ innings: 1, over: 2, bucket: '6-10' }),
    });
    assert.equal(okRes.status, 201);

    // Duplicate prediction for over 2 -> 409
    const dupRes = await fetch(`${baseUrl}/api/matches/demo/predictions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${fanToken}` },
      body: JSON.stringify({ innings: 1, over: 2, bucket: '0-5' }),
    });
    assert.equal(dupRes.status, 409);
  });

  it('Fan chat enforces AI moderation (422) and rate limit (429)', async () => {
    const abusiveRes = await fetch(`${baseUrl}/api/matches/demo/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${fanToken}` },
      body: JSON.stringify({ text: 'You are an asshole!' }),
    });
    assert.equal(abusiveRes.status, 422);

    // 5 valid messages allowed
    for (let i = 1; i <= 5; i++) {
      const ok = await fetch(`${baseUrl}/api/matches/demo/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${fanToken}` },
        body: JSON.stringify({ text: `Go India! #${i}` }),
      });
      assert.equal(ok.status, 201);
    }

    // 6th message within 10s -> 429
    const rateLimited = await fetch(`${baseUrl}/api/matches/demo/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${fanToken}` },
      body: JSON.stringify({ text: 'Message #6' }),
    });
    assert.equal(rateLimited.status, 429);
  });

  it('Ask the match answers from stored data and refuses unknown questions', async () => {
    const topRes = await fetch(`${baseUrl}/api/matches/demo/ask`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ question: 'Who is the top scorer?' }),
    });
    assert.equal(topRes.status, 200);
    const topData = await topRes.json();
    assert.match(topData.answer, /runs/i);

    const unknownRes = await fetch(`${baseUrl}/api/matches/demo/ask`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ question: 'What is the stadium weather forecast tomorrow?' }),
    });
    assert.equal(unknownRes.status, 200);
    const unknownData = await unknownRes.json();
    assert.match(unknownData.answer, /cannot answer/i);
  });
});
