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

function formatBallRow(row) {
  if (!row) return null;
  return {
    type: 'ball',
    id: row.id,
    matchId: row.match_id,
    cycle: row.cycle,
    seq: row.seq,
    innings: row.innings,
    over: row.over_num,
    ballInOver: row.ball_in_over,
    overDisplay: `${row.over_num - 1}.${row.ball_in_over}`,
    legalBall: Boolean(row.legal_ball),
    batsman: row.batsman,
    nonStriker: row.non_striker,
    bowler: row.bowler,
    runs: row.runs,
    batRuns: row.bat_runs,
    extraRuns: row.extra_runs,
    extraType: row.extra_type,
    isWicket: Boolean(row.is_wicket),
    wicketType: row.wicket_type,
    dismissedPlayer: row.dismissed_player,
    totalRuns: row.total_runs,
    totalWickets: row.total_wickets,
    totalLegalBalls: row.total_legal_balls,
    overs: formatOvers(row.total_legal_balls),
    runRate: calcRunRate(row.total_runs, row.total_legal_balls),
    commentary: row.commentary,
    createdAt: row.created_at,
  };
}

function getInningsTotals(db, matchId, cycle, innings) {
  const lastBall = db
    .prepare(
      `SELECT total_runs, total_wickets, total_legal_balls, over_num
       FROM balls
       WHERE match_id = ? AND cycle = ? AND innings = ?
       ORDER BY seq DESC LIMIT 1`
    )
    .get(matchId, cycle, innings);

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
    runs: lastBall.total_runs,
    wickets: lastBall.total_wickets,
    legalBalls: lastBall.total_legal_balls,
    overs: formatOvers(lastBall.total_legal_balls),
    runRate: calcRunRate(lastBall.total_runs, lastBall.total_legal_balls),
    startedOver: lastBall.over_num,
  };
}

function getMatchState(db, matchId) {
  const match = db.prepare('SELECT * FROM matches WHERE id = ?').get(matchId);
  if (!match) return null;

  const currentTotals = getInningsTotals(db, matchId, match.cycle, match.current_innings);
  const innings1 =
    match.current_innings === 1
      ? currentTotals
      : getInningsTotals(db, matchId, match.cycle, 1);

  const lastSeqRow = db
    .prepare('SELECT COALESCE(MAX(seq), 0) AS maxSeq FROM balls WHERE match_id = ?')
    .get(matchId);

  const recentRows = db
    .prepare(
      `SELECT * FROM balls
       WHERE match_id = ? AND cycle = ? AND innings = ?
       ORDER BY seq DESC LIMIT 12`
    )
    .all(matchId, match.cycle, match.current_innings);

  const latestBall = recentRows[0] ? formatBallRow(recentRows[0]) : null;
  const nextPredictableOver = Math.min(
    match.overs_limit,
    currentTotals.startedOver + 1
  );

  const summaryRows = db
    .prepare(
      `SELECT innings, summary_json FROM innings_summaries
       WHERE match_id = ? AND cycle = ? ORDER BY innings ASC`
    )
    .all(matchId, match.cycle);

  const summaries = summaryRows.map((r) => ({
    innings: r.innings,
    ...JSON.parse(r.summary_json),
  }));

  return {
    id: match.id,
    title: match.title,
    teamA: match.team_a,
    teamB: match.team_b,
    teamAShort: match.team_a_short,
    teamBShort: match.team_b_short,
    oversLimit: match.overs_limit,
    status: match.status,
    currentInnings: match.current_innings,
    battingTeam: match.batting_team,
    bowlingTeam: match.bowling_team,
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
    lastSeq: lastSeqRow.maxSeq,
    latestBall,
    recentBalls: recentRows.map(formatBallRow).reverse(),
    summaries,
    updatedAt: match.updated_at,
  };
}

function getCurrentLineupState(db, match) {
  const battingRoster = (TEAMS[match.batting_team] || TEAMS.India).batters;
  const bowlingRoster = (TEAMS[match.bowling_team] || TEAMS.Australia).bowlers;

  const balls = db
    .prepare(
      `SELECT batsman, non_striker, bowler, bat_runs, legal_ball, is_wicket, dismissed_player, over_num
       FROM balls
       WHERE match_id = ? AND cycle = ? AND innings = ?
       ORDER BY seq ASC`
    )
    .all(match.id, match.cycle, match.current_innings);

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

  // Replay lightweight batter rotation
  for (const b of balls) {
    striker = b.batsman;
    nonStriker = b.non_striker;
    if (b.is_wicket) {
      const incoming = battingRoster[nextBatterIndex] || `Batter ${nextBatterIndex + 1}`;
      nextBatterIndex += 1;
      if (b.dismissed_player === striker) {
        striker = incoming;
      } else {
        nonStriker = incoming;
      }
    } else if (b.bat_runs % 2 === 1) {
      [striker, nonStriker] = [nonStriker, striker];
    }

    if (b.legal_ball) {
      prevLegalBalls += 1;
      if (prevLegalBalls % 6 === 0) {
        [striker, nonStriker] = [nonStriker, striker];
      }
    }
  }

  const totals = getInningsTotals(db, match.id, match.cycle, match.current_innings);
  const currentOverIndex = Math.floor(totals.legalBalls / 6);
  const bowler = bowlingRoster[currentOverIndex % bowlingRoster.length];

  return {
    striker,
    nonStriker,
    bowler,
    nextBatterIndex,
    prevLegalBalls: totals.legalBalls,
    prevRuns: totals.runs,
    prevWickets: totals.wickets,
  };
}

function generateRandomDelivery(lineup) {
  const roll = Math.random();
  let batRuns = 0;
  let extraRuns = 0;
  let extraType = null;
  let legalBall = 1;
  let isWicket = 0;
  let wicketType = null;
  let dismissedPlayer = null;

  if (roll < 0.05) {
    // Wide
    extraType = 'wide';
    extraRuns = 1;
    legalBall = 0;
  } else if (roll < 0.07) {
    // No ball + 0 or 1
    extraType = 'noball';
    extraRuns = 1;
    batRuns = Math.random() < 0.4 ? 1 : 0;
    legalBall = 0;
  } else if (roll < 0.125) {
    // Wicket
    isWicket = 1;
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

function recordDelivery(db, matchId, input = {}) {
  const match = db.prepare('SELECT * FROM matches WHERE id = ?').get(matchId);
  if (!match) {
    const err = new Error('Match not found');
    err.status = 404;
    throw err;
  }

  const lineup = getCurrentLineupState(db, match);
  const sim = generateRandomDelivery(lineup);

  const extraType = input.extraType !== undefined ? input.extraType : sim.extraType;
  const legalBall =
    extraType === 'wide' || extraType === 'noball'
      ? 0
      : input.legalBall !== undefined
        ? Number(Boolean(input.legalBall))
        : sim.legalBall;

  const isWicket =
    input.isWicket !== undefined ? Number(Boolean(input.isWicket)) : sim.isWicket;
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
  const newTotalLegalBalls = lineup.prevLegalBalls + legalBall;
  const ballInOver = legalBall
    ? ((lineup.prevLegalBalls % 6) + 1)
    : (lineup.prevLegalBalls % 6);

  const newTotalRuns = lineup.prevRuns + totalBallRuns;
  const newTotalWickets = lineup.prevWickets + isWicket;

  const maxSeqRow = db
    .prepare('SELECT COALESCE(MAX(seq), 0) AS maxSeq FROM balls WHERE match_id = ?')
    .get(matchId);
  const seq = maxSeqRow.maxSeq + 1;
  const now = Date.now();

  const insertResult = db
    .prepare(
      `INSERT INTO balls (
        match_id, cycle, seq, innings, over_num, ball_in_over, legal_ball,
        batsman, non_striker, bowler, runs, bat_runs, extra_runs, extra_type,
        is_wicket, wicket_type, dismissed_player, total_runs, total_wickets,
        total_legal_balls, commentary, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      matchId,
      match.cycle,
      seq,
      match.current_innings,
      overNum,
      ballInOver,
      legalBall,
      batsman,
      nonStriker,
      bowler,
      totalBallRuns,
      batRuns,
      extraRuns,
      extraType,
      isWicket,
      wicketType,
      dismissedPlayer,
      newTotalRuns,
      newTotalWickets,
      newTotalLegalBalls,
      null,
      now
    );

  const ballRow = db
    .prepare('SELECT * FROM balls WHERE id = ?')
    .get(insertResult.lastInsertRowid);
  const ball = formatBallRow(ballRow);

  // Check if over completed -> score predictions for (matchId, cycle, innings, overNum)
  let scoredPredictions = [];
  const overCompleted = legalBall === 1 && newTotalLegalBalls % 6 === 0;
  if (overCompleted) {
    const overRunsRow = db
      .prepare(
        `SELECT COALESCE(SUM(runs), 0) AS overRuns
         FROM balls
         WHERE match_id = ? AND cycle = ? AND innings = ? AND over_num = ?`
      )
      .get(matchId, match.cycle, match.current_innings, overNum);

    const actualBucket = getBucketForRuns(overRunsRow.overRuns);
    const pending = db
      .prepare(
        `SELECT id, user_id, bucket FROM predictions
         WHERE match_id = ? AND cycle = ? AND innings = ? AND over_num = ? AND scored = 0`
      )
      .all(matchId, match.cycle, match.current_innings, overNum);

    const updateStmt = db.prepare(
      'UPDATE predictions SET points = ?, scored = 1 WHERE id = ?'
    );

    for (const p of pending) {
      const pts = scorePredictionBucket(p.bucket, actualBucket);
      updateStmt.run(pts, p.id);
      scoredPredictions.push({
        userId: p.user_id,
        innings: match.current_innings,
        over: overNum,
        predicted: p.bucket,
        actualBucket,
        actualRuns: overRunsRow.overRuns,
        points: pts,
      });
    }
  }

  // Check if innings ended
  const maxBalls = match.overs_limit * 6;
  const targetChased =
    match.current_innings === 2 &&
    match.target !== null &&
    newTotalRuns >= match.target;
  const inningsEnded =
    newTotalWickets >= 10 || newTotalLegalBalls >= maxBalls || targetChased;

  let endedInnings = null;
  let matchLooped = false;

  if (inningsEnded) {
    endedInnings = match.current_innings;
    if (match.current_innings === 1) {
      db.prepare(
        `UPDATE matches
         SET current_innings = 2, batting_team = ?, bowling_team = ?, target = ?, updated_at = ?
         WHERE id = ?`
      ).run(match.team_b, match.team_a, newTotalRuns + 1, now, matchId);
    } else if (matchId === 'demo') {
      // Loop demo match forever with monotonically increasing seq
      db.prepare(
        `UPDATE matches
         SET cycle = cycle + 1, current_innings = 1, batting_team = ?, bowling_team = ?, target = NULL, status = 'live', updated_at = ?
         WHERE id = ?`
      ).run(match.team_a, match.team_b, now, matchId);
      matchLooped = true;
    } else {
      db.prepare(
        `UPDATE matches SET status = 'completed', updated_at = ? WHERE id = ?`
      ).run(now, matchId);
    }
  } else {
    db.prepare('UPDATE matches SET updated_at = ? WHERE id = ?').run(now, matchId);
  }

  return {
    ball,
    overCompleted,
    scoredPredictions,
    endedInnings,
    endedCycle: match.cycle,
    matchLooped,
    matchState: getMatchState(db, matchId),
  };
}

function getMatchStats(db, matchId, cycleOverride = null, inningsOverride = null) {
  const match = db.prepare('SELECT * FROM matches WHERE id = ?').get(matchId);
  if (!match) return null;

  const cycle = cycleOverride ?? match.cycle;
  const inningsFilter = inningsOverride ? 'AND innings = ?' : '';
  const params = inningsOverride ? [matchId, cycle, inningsOverride] : [matchId, cycle];

  const balls = db
    .prepare(
      `SELECT * FROM balls
       WHERE match_id = ? AND cycle = ? ${inningsFilter}
       ORDER BY seq ASC`
    )
    .all(...params);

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
    bat.runs += b.bat_runs;
    if (b.extra_type !== 'wide') bat.balls += 1;
    if (b.bat_runs === 4) {
      bat.fours += 1;
      totalFours += 1;
    }
    if (b.bat_runs === 6) {
      bat.sixes += 1;
      totalSixes += 1;
    }
    if (b.is_wicket && b.dismissed_player === b.batsman) {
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
    if (b.legal_ball) bowl.legalBalls += 1;
    if (b.is_wicket && b.wicket_type !== 'runout') bowl.wickets += 1;

    if (b.extra_type && extras[b.extra_type] !== undefined) {
      extras[b.extra_type] += b.extra_runs;
      extras.total += b.extra_runs;
    }

    const overKey = `Innings ${b.innings} Over ${b.over_num}`;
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

  const state = getMatchState(db, matchId);

  return {
    matchTitle: match.title,
    teamA: match.team_a,
    teamB: match.team_b,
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
