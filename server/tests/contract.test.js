const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { WebSocket } = require('ws');
const { createServerApp } = require('../../dist-server/server/app');
const { createSqliteStore } = require('../../dist-server/server/sqliteStore');
const { scorePredictionBucket, getBucketForRuns } = require('../../dist-server/server/cricket');

describe('Krikbuzz Live Contract & Unit Tests', () => {
  let ctx;
  let baseUrl;
  let wsBaseUrl;
  let fanToken;
  let adminToken;

  before(async () => {
    const store = createSqliteStore(':memory:');
    ctx = createServerApp({ store, disableAsyncAI: true });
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

  it('Google Auth config and verified token sign-in/up work safely', async () => {
    const cfgRes = await fetch(`${baseUrl}/api/auth/config`);
    assert.equal(cfgRes.status, 200);
    const cfgData = await cfgRes.json();
    assert.equal(typeof cfgData.googleEnabled, 'boolean');

    // Separate app instance with injectable Google token verifier
    const gCtx = createServerApp({
      store: createSqliteStore(':memory:'),
      disableAsyncAI: true,
      googleClientId: 'test-client-id.apps.googleusercontent.com',
      verifyGoogleToken: async (token) => {
        if (token === 'valid-google-token') {
          return {
            sub: 'google-sub-123',
            email: 'gfan@example.com',
            email_verified: true,
            name: 'Google Fan',
            picture: 'https://example.com/avatar.png',
          };
        }
        throw new Error('Invalid token');
      },
    });
    await new Promise((resolve) => gCtx.server.listen(0, '127.0.0.1', resolve));
    const gBase = `http://127.0.0.1:${gCtx.server.address().port}`;

    try {
      const gCfg = await (await fetch(`${gBase}/api/auth/config`)).json();
      assert.equal(gCfg.googleEnabled, true);
      assert.equal(gCfg.googleClientId, 'test-client-id.apps.googleusercontent.com');

      const badRes = await fetch(`${gBase}/api/auth/google`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ credential: 'bad-token' }),
      });
      assert.equal(badRes.status, 401);

      const okRes1 = await fetch(`${gBase}/api/auth/google`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ credential: 'valid-google-token' }),
      });
      assert.equal(okRes1.status, 200);
      const ok1 = await okRes1.json();
      assert.ok(ok1.token);
      assert.equal(ok1.user.role, 'fan');
      assert.equal(ok1.user.provider, 'google');
      assert.equal(ok1.user.avatar, 'https://example.com/avatar.png');

      // Second Google login returns same user id
      const okRes2 = await fetch(`${gBase}/api/auth/google`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ credential: 'valid-google-token' }),
      });
      const ok2 = await okRes2.json();
      assert.equal(ok2.user.id, ok1.user.id);

      // Google-only user cannot authenticate with empty/wrong password
      const pwRes = await fetch(`${gBase}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'gfan@example.com', password: 'password123' }),
      });
      assert.equal(pwRes.status, 401);
    } finally {
      await gCtx.close();
    }
  });

  it('Distributed tick lock prevents double ticks and /api/health reports aiProvider & redis', async () => {
    const sStore = createSqliteStore(':memory:');
    const sCtx = createServerApp({
      store: sStore,
      enableAutoTicker: false,
      simulatorIntervalMs: 2000,
      disableAsyncAI: true,
      skipStatic: true,
    });
    await new Promise((resolve) => sCtx.server.listen(0, '127.0.0.1', resolve));
    const sBase = `http://127.0.0.1:${sCtx.server.address().port}`;
    try {
      const h = await (await fetch(`${sBase}/api/health`)).json();
      assert.equal(h.status, 'ok');
      assert.ok(['gemini', 'groq', 'openrouter', 'openai', 'fallback'].includes(h.aiProvider));
      assert.ok(['connected', 'connecting', 'disabled'].includes(h.redis));

      // First tick acquires lock and emits ball #1; immediate second tick is skipped by lock
      const t1 = await sCtx.tryTickDemoMatch();
      const t2 = await sCtx.tryTickDemoMatch();
      assert.equal(t1, true);
      assert.equal(t2, false);

      const m = await (await fetch(`${sBase}/api/matches/demo`)).json();
      assert.equal(m.match.lastSeq, 1);
    } finally {
      await sCtx.close();
    }
  });

  it('Admin Dashboard APIs enforce admin role and handle CRUD safely', async () => {
    // Unauth & fan blocked
    assert.equal((await fetch(`${baseUrl}/api/admin/overview`)).status, 401);
    assert.equal(
      (await fetch(`${baseUrl}/api/admin/overview`, {
        headers: { Authorization: `Bearer ${fanToken}` },
      })).status,
      403
    );
    assert.equal(
      (await fetch(`${baseUrl}/api/admin/users`, {
        headers: { Authorization: `Bearer ${fanToken}` },
      })).status,
      403
    );

    // Admin overview & users
    const ov = await (
      await fetch(`${baseUrl}/api/admin/overview`, {
        headers: { Authorization: `Bearer ${adminToken}` },
      })
    ).json();
    assert.ok(ov.stats.totalUsers >= 2);

    const usersList = await (
      await fetch(`${baseUrl}/api/admin/users`, {
        headers: { Authorization: `Bearer ${adminToken}` },
      })
    ).json();
    const fanUser = usersList.users.find((u) => u.email === 'fan1@example.com');
    const adminUser = usersList.users.find((u) => u.email === 'admin@krikbuzz.live');
    assert.ok(fanUser && adminUser);
    assert.equal(fanUser.passwordHash, undefined);

    // Admin cannot delete self or demote self
    assert.equal(
      (
        await fetch(`${baseUrl}/api/admin/users/${adminUser.id}`, {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${adminToken}` },
        })
      ).status,
      400
    );

    // Admin renames & updates fan role
    const patchUserRes = await fetch(`${baseUrl}/api/admin/users/${fanUser.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ name: 'Virat Updated', role: 'fan' }),
    });
    assert.equal(patchUserRes.status, 200);
    assert.equal((await patchUserRes.json()).user.name, 'Virat Updated');

    // Create, update, reset, and delete a custom match (and protect 'demo')
    const createM = await fetch(`${baseUrl}/api/admin/matches`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ id: 'ipl-test', teamA: 'CSK', teamB: 'MI', oversLimit: 10 }),
    });
    assert.equal(createM.status, 201);

    const pauseM = await fetch(`${baseUrl}/api/admin/matches/ipl-test`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ status: 'paused', title: 'CSK vs MI Qualifier' }),
    });
    assert.equal(pauseM.status, 200);
    assert.equal((await pauseM.json()).match.status, 'paused');

    const delDemo = await fetch(`${baseUrl}/api/admin/matches/demo`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(delDemo.status, 400);

    const delM = await fetch(`${baseUrl}/api/admin/matches/ipl-test`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(delM.status, 200);

    // Edit & delete ball commentary
    const editBall = await fetch(`${baseUrl}/api/admin/matches/demo/balls/1`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ commentary: 'Admin corrected line' }),
    });
    assert.equal(editBall.status, 200);
    assert.equal((await editBall.json()).ball.commentary, 'Admin corrected line');

    // Clear leaderboard & delete chat message
    const chatMsgs = await (await fetch(`${baseUrl}/api/matches/demo/chat`)).json();
    assert.ok(chatMsgs.messages.length > 0);
    const delChat = await fetch(`${baseUrl}/api/admin/chat/${chatMsgs.messages[0].id}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(delChat.status, 200);

    const clearLb = await fetch(`${baseUrl}/api/admin/matches/demo/predictions`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(clearLb.status, 200);

    // Delete fan user
    const delFan = await fetch(`${baseUrl}/api/admin/users/${fanUser.id}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(delFan.status, 200);
  });
});
