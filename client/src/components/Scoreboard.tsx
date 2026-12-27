import React, { useEffect, useState } from 'react';
import { formatBallBadge, getBallPillClass } from '../utils/ballFormat';
import type { MatchState, MatchStats } from '../types';

interface ScoreboardProps {
  match: MatchState | null;
  stats: MatchStats | null;
}

export default function Scoreboard({ match, stats }: ScoreboardProps) {
  const [eventFlash, setEventFlash] = useState('');

  useEffect(() => {
    const latest = match?.latestBall;
    if (!latest) return undefined;
    if (latest.isWicket) setEventFlash('event-wicket');
    else if (latest.batRuns === 6) setEventFlash('event-six');
    else if (latest.batRuns === 4) setEventFlash('event-four');
    else setEventFlash('');

    const t = setTimeout(() => setEventFlash(''), 600);
    return () => clearTimeout(t);
  }, [match?.lastSeq, match?.latestBall]);

  if (!match) return null;

  const oversLimit = match.oversLimit || 20;
  const projectedScore = match.runRate > 0 ? Math.round(match.runRate * oversLimit) : 0;

  const ballsRemaining = Math.max(0, oversLimit * 6 - (match.legalBalls || 0));
  const runsNeeded = match.target ? Math.max(0, match.target - match.runs) : null;
  const requiredRR =
    runsNeeded !== null && ballsRemaining > 0
      ? ((runsNeeded * 6) / ballsRemaining).toFixed(2)
      : null;

  const latestBall = match.latestBall;
  const strikerName = latestBall?.batsman;
  const nonStrikerName = latestBall?.nonStriker;
  const bowlerName = latestBall?.bowler;

  const findBatter = (name: string) =>
    stats?.topScorers?.find((b) => b.name === name && b.innings === match.currentInnings) ||
    stats?.topScorers?.find((b) => b.name === name);

  const findBowler = (name: string) =>
    stats?.topBowlers?.find((b) => b.name === name && b.innings === match.currentInnings) ||
    stats?.topBowlers?.find((b) => b.name === name);

  const strikerStats = strikerName ? findBatter(strikerName) : null;
  const nonStrikerStats = nonStrikerName ? findBatter(nonStrikerName) : null;
  const bowlerStats = bowlerName ? findBowler(bowlerName) : null;

  const recentBalls = match.recentBalls || [];
  const latestSeq = recentBalls[recentBalls.length - 1]?.seq;
  const latestSummary = match.summaries?.[match.summaries.length - 1];

  return (
    <section className="card scoreboard" aria-label="Live Scoreboard" aria-live="polite">
      <div className="scoreboard-top">
        <div className="match-meta-row">
          <span>
            {match.teamA} vs {match.teamB}
          </span>
          <span className="tag">T20</span>
          <span className="tag tag-live">LIVE</span>
          <span className="tag">Innings {match.currentInnings}</span>
        </div>
        <div className="meta-text">
          {match.currentInnings === 2 && match.innings1Score
            ? `${match.bowlingTeam} 1st Inn: ${match.innings1Score.runs}/${match.innings1Score.wickets} (${match.innings1Score.overs})`
            : `${oversLimit} Overs Match`}
        </div>
      </div>

      <div className="scoreboard-main">
        <div className="score-primary">
          <div className="score-team-name">{match.battingTeam}</div>
          <div className="score-figure-row">
            <span className={`score-big ${eventFlash}`}>
              {match.runs}/{match.wickets}
            </span>
            <span className="score-overs">
              {match.overs} / {oversLimit} ov
            </span>
          </div>
        </div>

        <div className="score-kpis">
          <div className="kpi-box">
            <div className="kpi-label">CRR</div>
            <div className="kpi-val">{match.runRate}</div>
          </div>

          {match.currentInnings === 1 ? (
            <div className="kpi-box">
              <div className="kpi-label">Projected</div>
              <div className="kpi-val" style={{ color: 'var(--gold)' }}>
                {projectedScore || '—'}
              </div>
            </div>
          ) : (
            <>
              <div className="kpi-box">
                <div className="kpi-label">Target</div>
                <div className="kpi-val">{match.target}</div>
              </div>
              {requiredRR && (
                <div className="kpi-box">
                  <div className="kpi-label">RRR</div>
                  <div className="kpi-val" style={{ color: 'var(--red)' }}>
                    {requiredRR}
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </div>

      {latestBall && (
        <div className="players-grid">
          <div className="player-card">
            <div>
              <div className="player-role">Striker *</div>
              <div className="player-name">{strikerName}</div>
            </div>
            <div className="player-nums">
              {strikerStats ? `${strikerStats.runs} (${strikerStats.balls})` : '—'}
              <div className="player-sub">
                {strikerStats ? `SR ${strikerStats.strikeRate}` : 'At crease'}
              </div>
            </div>
          </div>

          <div className="player-card">
            <div>
              <div className="player-role">Non-Striker</div>
              <div className="player-name">{nonStrikerName}</div>
            </div>
            <div className="player-nums">
              {nonStrikerStats ? `${nonStrikerStats.runs} (${nonStrikerStats.balls})` : '—'}
              <div className="player-sub">
                {nonStrikerStats ? `SR ${nonStrikerStats.strikeRate}` : 'Partner'}
              </div>
            </div>
          </div>

          <div className="player-card">
            <div>
              <div className="player-role">Bowler</div>
              <div className="player-name">{bowlerName}</div>
            </div>
            <div className="player-nums">
              {bowlerStats
                ? `${bowlerStats.wickets}-${bowlerStats.runsConceded} (${bowlerStats.overs})`
                : '—'}
              <div className="player-sub">
                {bowlerStats ? `Econ ${bowlerStats.economy}` : 'Bowling'}
              </div>
            </div>
          </div>
        </div>
      )}

      <div className="recent-row" aria-label="Recent deliveries">
        <span className="recent-label">Over {match.startedOver || 1} · Recent</span>
        {recentBalls.length === 0 ? (
          <span className="meta-text">Waiting for first delivery...</span>
        ) : (
          recentBalls.map((b) => (
            <span
              key={b.seq}
              className={getBallPillClass(b, b.seq === latestSeq)}
              title={`Over ${b.overDisplay}: ${b.bowler} to ${b.batsman}`}
            >
              {formatBallBadge(b)}
            </span>
          ))
        )}
      </div>

      {latestSummary && (
        <div className="innings-summary">
          <h3>{latestSummary.headline}</h3>
          <ul>
            {latestSummary.highlights.map((h, i) => (
              <li key={i}>{h}</li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
