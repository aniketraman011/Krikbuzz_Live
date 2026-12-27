import React from 'react';
import { BarChart3, Trophy } from 'lucide-react';
import type { LeaderboardEntry, MatchStats } from '../types';

interface SidebarProps {
  leaderboard: LeaderboardEntry[];
  stats: MatchStats | null;
}

export default function Sidebar({ leaderboard, stats }: SidebarProps) {
  const topBat = stats?.topScorers?.[0];
  const topBowl = stats?.topBowlers?.[0];

  return (
    <aside className="sidebar-stack" aria-label="Leaderboard and Match Insights">
      <div className="card">
        <div className="section-header">
          <h2 className="card-heading">
            <Trophy size={17} color="var(--gold)" />
            Live Leaderboard
          </h2>
        </div>

        {leaderboard.length === 0 ? (
          <div className="empty-state">
            No points scored yet. Predict an over to climb the leaderboard!
          </div>
        ) : (
          <table className="data-table">
            <thead>
              <tr>
                <th>Rank</th>
                <th>Fan</th>
                <th>Pts</th>
                <th>Hits</th>
              </tr>
            </thead>
            <tbody>
              {leaderboard.map((row, idx) => {
                const rankClass =
                  idx === 0
                    ? 'rank-badge rank-1'
                    : idx === 1
                      ? 'rank-badge rank-2'
                      : idx === 2
                        ? 'rank-badge rank-3'
                        : 'rank-badge';
                return (
                  <tr key={row.userId}>
                    <td>
                      <span className={rankClass}>{idx + 1}</span>
                    </td>
                    <td>
                      <strong>{row.name}</strong>
                    </td>
                    <td>
                      <strong>{row.points}</strong>
                    </td>
                    <td>{row.exactHits}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      <div className="card">
        <div className="section-header">
          <h2 className="card-heading">
            <BarChart3 size={17} color="var(--blue)" />
            Match Insights
          </h2>
        </div>

        {!stats ? (
          <div className="skeleton" style={{ height: 120 }} />
        ) : (
          <div className="insights-grid">
            <div className="insight-tile">
              <div className="kpi-label">Fours</div>
              <div className="insight-val" style={{ color: 'var(--blue)' }}>
                {stats.totalFours}
              </div>
            </div>

            <div className="insight-tile">
              <div className="kpi-label">Sixes</div>
              <div className="insight-val" style={{ color: 'var(--gold)' }}>
                {stats.totalSixes}
              </div>
            </div>

            <div className="insight-tile" style={{ gridColumn: '1 / -1' }}>
              <div className="kpi-label">Extras</div>
              <div style={{ marginTop: 3, fontWeight: 600, fontSize: 13 }}>
                {stats.extras?.total ?? 0} total (WD {stats.extras?.wide ?? 0}, NB{' '}
                {stats.extras?.noball ?? 0})
              </div>
            </div>

            <div className="insight-tile" style={{ gridColumn: '1 / -1' }}>
              <div className="kpi-label">Top Batter</div>
              <div style={{ marginTop: 4, fontWeight: 600, fontSize: 13 }}>
                {topBat
                  ? `${topBat.name} — ${topBat.runs} (${topBat.balls}b, SR ${topBat.strikeRate})`
                  : 'No runs recorded yet'}
              </div>
            </div>

            <div className="insight-tile" style={{ gridColumn: '1 / -1' }}>
              <div className="kpi-label">Top Bowler</div>
              <div style={{ marginTop: 4, fontWeight: 600, fontSize: 13 }}>
                {topBowl
                  ? `${topBowl.name} — ${topBowl.wickets}/${topBowl.runsConceded} (${topBowl.overs} ov)`
                  : 'No overs bowled yet'}
              </div>
            </div>
          </div>
        )}
      </div>
    </aside>
  );
}
