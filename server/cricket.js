const TEAMS = {
  India: {
    short: 'IND',
    batters: [
      'Rohit Sharma',
      'Yashasvi Jaiswal',
      'Virat Kohli',
      'Suryakumar Yadav',
      'Rishabh Pant',
      'Hardik Pandya',
      'Ravindra Jadeja',
      'Axar Patel',
      'Kuldeep Yadav',
      'Jasprit Bumrah',
      'Arshdeep Singh',
    ],
    bowlers: [
      'Jasprit Bumrah',
      'Arshdeep Singh',
      'Hardik Pandya',
      'Axar Patel',
      'Kuldeep Yadav',
      'Ravindra Jadeja',
    ],
  },
  Australia: {
    short: 'AUS',
    batters: [
      'Travis Head',
      'Mitchell Marsh',
      'Glenn Maxwell',
      'Marcus Stoinis',
      'Tim David',
      'Matthew Wade',
      'Pat Cummins',
      'Mitchell Starc',
      'Adam Zampa',
      'Josh Hazlewood',
      'Nathan Ellis',
    ],
    bowlers: [
      'Mitchell Starc',
      'Josh Hazlewood',
      'Pat Cummins',
      'Adam Zampa',
      'Glenn Maxwell',
      'Marcus Stoinis',
    ],
  },
};

const VALID_BUCKETS = ['0-5', '6-10', '11+'];

function formatOvers(legalBalls) {
  const completed = Math.floor(legalBalls / 6);
  const rem = legalBalls % 6;
  return `${completed}.${rem}`;
}

function calcRunRate(runs, legalBalls) {
  if (!legalBalls || legalBalls <= 0) return 0;
  return Number(((runs * 6) / legalBalls).toFixed(2));
}

function getBucketForRuns(runs) {
  if (runs <= 5) return '0-5';
  if (runs <= 10) return '6-10';
  return '11+';
}

function scorePredictionBucket(predicted, actualBucket) {
  if (predicted === actualBucket) return 10;
  const idxA = VALID_BUCKETS.indexOf(predicted);
  const idxB = VALID_BUCKETS.indexOf(actualBucket);
  if (idxA !== -1 && idxB !== -1 && Math.abs(idxA - idxB) === 1) return 3;
  return 0;
}

function formatBallRow(doc) {
  if (!doc) return null;
  return {
    type: 'ball',
    id: doc.id,
    matchId: doc.matchId,
    cycle: doc.cycle,
    seq: doc.seq,
    innings: doc.innings,
    over: doc.over,
    ballInOver: doc.ballInOver,
    overDisplay: `${doc.over - 1}.${doc.ballInOver}`,
    legalBall: Boolean(doc.legalBall),
    batsman: doc.batsman,
    nonStriker: doc.nonStriker,
    bowler: doc.bowler,
    runs: doc.runs,
    batRuns: doc.batRuns,
    extraRuns: doc.extraRuns,
    extraType: doc.extraType,
    isWicket: Boolean(doc.isWicket),
    wicketType: doc.wicketType,
    dismissedPlayer: doc.dismissedPlayer,
    totalRuns: doc.totalRuns,
    totalWickets: doc.totalWickets,
    totalLegalBalls: doc.totalLegalBalls,
    overs: formatOvers(doc.totalLegalBalls),
    runRate: calcRunRate(doc.totalRuns, doc.totalLegalBalls),
    commentary: doc.commentary,
    createdAt: doc.createdAt,
  };
}

function totalsFromBall(lastBall) {
  if (!lastBall) {
    return {
      runs: 0,
      wickets: 0,
      legalBalls: 0,
      overs: '0.0',
      runRate: 0,
      startedOver: 0,
    };
  }
  return {
    runs: lastBall.totalRuns,
    wickets: lastBall.totalWickets,
    legalBalls: lastBall.totalLegalBalls,
    overs: formatOvers(lastBall.totalLegalBalls),
    runRate: calcRunRate(lastBall.totalRuns, lastBall.totalLegalBalls),
    startedOver: lastBall.over,
  };
}

async function getMatchState(store, matchId) {
  const match = await store.getMatch(matchId);
  if (!match) return null;

  const [recentDocs, maxSeq, summaries, inn1Recent] = await Promise.all([
    store.getRecentBalls(matchId, match.cycle, match.currentInnings, 12),
    store.getMaxSeq(matchId),
    store.getInningsSummaries(matchId, match.cycle),
    match.currentInnings === 1
      ? Promise.resolve(null)
      : store.getRecentBalls(matchId, match.cycle, 1, 1),
  ]);

  const currentTotals = totalsFromBall(recentDocs[0]);
  const innings1 =
    match.currentInnings === 1 ? currentTotals : totalsFromBall(inn1Recent?.[0]);

  const latestBall = recentDocs[0] ? formatBallRow(recentDocs[0]) : null;
  const nextPredictableOver = Math.min(match.oversLimit, currentTotals.startedOver + 1);

  return {
    id: match.id,
    title: match.title,
    teamA: match.teamA,
    teamB: match.teamB,
    teamAShort: match.teamAShort,
    teamBShort: match.teamBShort,
    oversLimit: match.oversLimit,
    status: match.status,
    currentInnings: match.currentInnings,
    battingTeam: match.battingTeam,
    bowlingTeam: match.bowlingTeam,
    target: match.target,
    cycle: match.cycle,
    runs: currentTotals.runs,
    wickets: currentTotals.wickets,
    legalBalls: currentTotals.legalBalls,
    overs: currentTotals.overs,
    runRate: currentTotals.runRate,
    startedOver: currentTotals.startedOver,
    nextPredictableOver,
    innings1Score: innings1,
    lastSeq: maxSeq,
    latestBall,
    recentBalls: recentDocs.map(formatBallRow).reverse(),
    summaries,
    updatedAt: match.updatedAt,
  };
}

async function getCurrentLineupState(store, match) {
  const battingRoster = (TEAMS[match.battingTeam] || TEAMS.India).batters;
  const bowlingRoster = (TEAMS[match.bowlingTeam] || TEAMS.Australia).bowlers;

  const balls = await store.getInningsBalls(match.id, match.cycle, match.currentInnings);

  if (balls.length === 0) {
    return {
      striker: battingRoster[0],
      nonStriker: battingRoster[1],
      bowler: bowlingRoster[0],
      nextBatterIndex: 2,
      prevLegalBalls: 0,
      prevRuns: 0,
      prevWickets: 0,
    };
  }

  let striker = battingRoster[0];
  let nonStriker = battingRoster[1];
  let nextBatterIndex = 2;
  let prevLegalBalls = 0;

  for (const b of balls) {
    striker = b.batsman;
    nonStriker = b.nonStriker;
    if (b.isWicket) {
      const incoming = battingRoster[nextBatterIndex] || `Batter ${nextBatterIndex + 1}`;
      nextBatterIndex += 1;
      if (b.dismissedPlayer === striker) {
        striker = incoming;
      } else {
        nonStriker = incoming;
      }
    } else if (b.batRuns % 2 === 1) {
      [striker, nonStriker] = [nonStriker, striker];
    }

    if (b.legalBall) {
      prevLegalBalls += 1;
      if (prevLegalBalls % 6 === 0) {
        [striker, nonStriker] = [nonStriker, striker];
      }
    }
  }

  const last = balls[balls.length - 1];
  const currentOverIndex = Math.floor(last.totalLegalBalls / 6);
  const bowler = bowlingRoster[currentOverIndex % bowlingRoster.length];

  return {
    striker,
    nonStriker,
    bowler,
    nextBatterIndex,
    prevLegalBalls: last.totalLegalBalls,
    prevRuns: last.totalRuns,
    prevWickets: last.totalWickets,
  };
}

function generateRandomDelivery(lineup) {
  const roll = Math.random();
  let batRuns = 0;
  let extraRuns = 0;
  let extraType = null;
  let legalBall = true;
  let isWicket = false;
  let wicketType = null;
  let dismissedPlayer = null;

  if (roll < 0.05) {
    extraType = 'wide';
    extraRuns = 1;
    legalBall = false;
  } else if (roll < 0.07) {
    extraType = 'noball';
    extraRuns = 1;
    batRuns = Math.random() < 0.4 ? 1 : 0;
    legalBall = false;
  } else if (roll < 0.125) {
    isWicket = true;
    const types = ['caught', 'bowled', 'lbw', 'runout'];
    wicketType = types[Math.floor(Math.random() * types.length)];
    dismissedPlayer = lineup.striker;
  } else if (roll < 0.42) {
    batRuns = 0;
  } else if (roll < 0.72) {
    batRuns = 1;
  } else if (roll < 0.82) {
    batRuns = 2;
  } else if (roll < 0.93) {
    batRuns = 4;
  } else {
    batRuns = 6;
  }

  return {
    batsman: lineup.striker,
    nonStriker: lineup.nonStriker,
    bowler: lineup.bowler,
    batRuns,
    extraRuns,
    extraType,
    legalBall,
    isWicket,
    wicketType,
    dismissedPlayer,
  };
}

async function recordDelivery(store, matchId, input = {}) {
  const match = await store.getMatch(matchId);
  if (!match) {
    const err = new Error('Match not found');
    err.status = 404;
    throw err;
  }

  const lineup = await getCurrentLineupState(store, match);
  const sim = generateRandomDelivery(lineup);

  const extraType = input.extraType !== undefined ? input.extraType : sim.extraType;
  const legalBall =
    extraType === 'wide' || extraType === 'noball'
      ? false
      : input.legalBall !== undefined
        ? Boolean(input.legalBall)
        : sim.legalBall;

  const isWicket =
    input.isWicket !== undefined ? Boolean(input.isWicket) : sim.isWicket;
  const batRuns =
    input.batRuns !== undefined
      ? Number(input.batRuns)
      : input.runs !== undefined && !extraType
        ? Number(input.runs)
        : sim.batRuns;
  const extraRuns =
    input.extraRuns !== undefined
      ? Number(input.extraRuns)
      : extraType === 'wide' || extraType === 'noball'
        ? 1
        : 0;
  const totalBallRuns =
    input.runs !== undefined ? Number(input.runs) : batRuns + extraRuns;

  const batsman = input.batsman || lineup.striker;
  const nonStriker = input.nonStriker || lineup.nonStriker;
  const bowler = input.bowler || lineup.bowler;
  const wicketType = isWicket ? input.wicketType || sim.wicketType || 'caught' : null;
  const dismissedPlayer = isWicket ? input.dismissedPlayer || batsman : null;

  const overNum = Math.floor(lineup.prevLegalBalls / 6) + 1;
  const newTotalLegalBalls = lineup.prevLegalBalls + (legalBall ? 1 : 0);
  const ballInOver = legalBall
    ? (lineup.prevLegalBalls % 6) + 1
    : lineup.prevLegalBalls % 6;

  const newTotalRuns = lineup.prevRuns + totalBallRuns;
  const newTotalWickets = lineup.prevWickets + (isWicket ? 1 : 0);

  const seq = await store.nextSeq(matchId);
  const now = Date.now();

  const savedBall = await store.insertBall({
    matchId,
    cycle: match.cycle,
    seq,
    innings: match.currentInnings,
    over: overNum,
    ballInOver,
    legalBall,
    batsman,
    nonStriker,
    bowler,
    runs: totalBallRuns,
    batRuns,
    extraRuns,
    extraType,
    isWicket,
    wicketType,
    dismissedPlayer,
    totalRuns: newTotalRuns,
    totalWickets: newTotalWickets,
    totalLegalBalls: newTotalLegalBalls,
    commentary: null,
    createdAt: now,
  });

  const ball = formatBallRow(savedBall);

  // Check if over completed -> score predictions for (matchId, cycle, innings, overNum)
  let scoredPredictions = [];
  const overCompleted = legalBall && newTotalLegalBalls % 6 === 0;
  if (overCompleted) {
    const [overRuns, pending] = await Promise.all([
      store.getOverRuns(matchId, match.cycle, match.currentInnings, overNum),
      store.getPendingPredictionsForOver(matchId, match.cycle, match.currentInnings, overNum),
    ]);

    const actualBucket = getBucketForRuns(overRuns);
    for (const p of pending) {
      const pts = scorePredictionBucket(p.bucket, actualBucket);
      await store.scorePrediction(p.id, pts);
      scoredPredictions.push({
        userId: p.userId,
        innings: match.currentInnings,
        over: overNum,
        predicted: p.bucket,
        actualBucket,
        actualRuns: overRuns,
        points: pts,
      });
    }
  }

  // Check if innings ended
  const maxBalls = match.oversLimit * 6;
  const targetChased =
    match.currentInnings === 2 &&
    match.target !== null &&
    newTotalRuns >= match.target;
  const inningsEnded =
    newTotalWickets >= 10 || newTotalLegalBalls >= maxBalls || targetChased;

  let endedInnings = null;
  let matchLooped = false;

  if (inningsEnded) {
    endedInnings = match.currentInnings;
    if (match.currentInnings === 1) {
      await store.updateMatch(matchId, {
        currentInnings: 2,
        battingTeam: match.teamB,
        bowlingTeam: match.teamA,
        target: newTotalRuns + 1,
        updatedAt: now,
      });
    } else if (matchId === 'demo') {
      await store.updateMatch(matchId, {
        cycle: match.cycle + 1,
        currentInnings: 1,
        battingTeam: match.teamA,
        bowlingTeam: match.teamB,
        target: null,
        status: 'live',
        updatedAt: now,
      });
      matchLooped = true;
    } else {
      await store.updateMatch(matchId, {
        status: 'completed',
        updatedAt: now,
      });
    }
  } else {
    await store.updateMatch(matchId, { updatedAt: now });
  }

  const matchState = await getMatchState(store, matchId);

  return {
    ball,
    overCompleted,
    scoredPredictions,
    endedInnings,
    endedCycle: match.cycle,
    matchLooped,
    matchState,
  };
}

async function getMatchStats(
  store,
  matchId,
  cycleOverride = null,
  inningsOverride = null,
  preloadedState = null
) {
  const match = await store.getMatch(matchId);
  if (!match) return null;

  const cycle = cycleOverride ?? match.cycle;
  const [balls, state] = await Promise.all([
    store.getCycleBalls(matchId, cycle, inningsOverride),
    preloadedState ? Promise.resolve(preloadedState) : getMatchState(store, matchId),
  ]);

  const batters = new Map();
  const bowlers = new Map();
  const extras = { wide: 0, noball: 0, bye: 0, legbye: 0, total: 0 };
  let totalFours = 0;
  let totalSixes = 0;
  const overRuns = {};

  for (const b of balls) {
    const key = `${b.innings}:${b.batsman}`;
    if (!batters.has(key)) {
      batters.set(key, {
        name: b.batsman,
        innings: b.innings,
        runs: 0,
        balls: 0,
        fours: 0,
        sixes: 0,
        out: false,
      });
    }
    const bat = batters.get(key);
    bat.runs += b.batRuns;
    if (b.extraType !== 'wide') bat.balls += 1;
    if (b.batRuns === 4) {
      bat.fours += 1;
      totalFours += 1;
    }
    if (b.batRuns === 6) {
      bat.sixes += 1;
      totalSixes += 1;
    }
    if (b.isWicket && b.dismissedPlayer === b.batsman) {
      bat.out = true;
    }

    const bowlKey = `${b.innings}:${b.bowler}`;
    if (!bowlers.has(bowlKey)) {
      bowlers.set(bowlKey, {
        name: b.bowler,
        innings: b.innings,
        runsConceded: 0,
        legalBalls: 0,
        wickets: 0,
      });
    }
    const bowl = bowlers.get(bowlKey);
    bowl.runsConceded += b.runs;
    if (b.legalBall) bowl.legalBalls += 1;
    if (b.isWicket && b.wicketType !== 'runout') bowl.wickets += 1;

    if (b.extraType && extras[b.extraType] !== undefined) {
      extras[b.extraType] += b.extraRuns;
      extras.total += b.extraRuns;
    }

    const overKey = `Innings ${b.innings} Over ${b.over}`;
    overRuns[overKey] = (overRuns[overKey] || 0) + b.runs;
  }

  const batterList = Array.from(batters.values())
    .map((b) => ({
      ...b,
      strikeRate: b.balls > 0 ? Number(((b.runs * 100) / b.balls).toFixed(1)) : 0,
    }))
    .sort((a, b) => b.runs - a.runs || a.balls - b.balls);

  const bowlerList = Array.from(bowlers.values())
    .map((b) => ({
      ...b,
      overs: formatOvers(b.legalBalls),
      economy: b.legalBalls > 0 ? Number(((b.runsConceded * 6) / b.legalBalls).toFixed(2)) : 0,
    }))
    .sort((a, b) => b.wickets - a.wickets || a.runsConceded - b.runsConceded);

  return {
    matchTitle: match.title,
    teamA: match.teamA,
    teamB: match.teamB,
    currentInnings: state.currentInnings,
    battingTeam: state.battingTeam,
    bowlingTeam: state.bowlingTeam,
    score: `${state.runs}/${state.wickets}`,
    runs: state.runs,
    wickets: state.wickets,
    overs: state.overs,
    runRate: state.runRate,
    target: state.target,
    totalBallsRecorded: balls.length,
    totalFours,
    totalSixes,
    extras,
    topScorers: batterList.slice(0, 5),
    topBowlers: bowlerList.slice(0, 5),
    overRuns,
  };
}

module.exports = {
  VALID_BUCKETS,
  formatOvers,
  calcRunRate,
  getBucketForRuns,
  scorePredictionBucket,
  formatBallRow,
  getMatchState,
  recordDelivery,
  getMatchStats,
};
