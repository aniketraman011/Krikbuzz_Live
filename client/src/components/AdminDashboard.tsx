import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  Edit3,
  MessageSquare,
  Pause,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Shield,
  Trash2,
  Trophy,
  Users,
  Zap,
  Check,
  X,
} from 'lucide-react';
import { apiUrl } from '../utils/config';
import { formatBallBadge, getAvatarColor, getBallPillClass, getInitials } from '../utils/ballFormat';
import type {
  AdminCounts,
  Ball,
  ChatMessage,
  LeaderboardEntry,
  MatchState,
  User,
} from '../types';

type AdminTab = 'scoring' | 'matches' | 'users' | 'leaderboard' | 'chat';

interface AdminDashboardProps {
  token: string;
  currentUser: User;
  onMatchMutated: () => void;
}

export default function AdminDashboard({
  token,
  currentUser,
  onMatchMutated,
}: AdminDashboardProps) {
  const [tab, setTab] = useState<AdminTab>('scoring');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [banner, setBanner] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const [counts, setCounts] = useState<AdminCounts | null>(null);
  const [dbMeta, setDbMeta] = useState({ database: '', pubsub: '', aiProvider: '', redis: '' });
  const [matches, setMatches] = useState<MatchState[]>([]);
  const [selectedMatchId, setSelectedMatchId] = useState('demo');
  const [users, setUsers] = useState<User[]>([]);
  const [balls, setBalls] = useState<Ball[]>([]);
  const [leaderboard, setLeaderboard] = useState<LeaderboardEntry[]>([]);
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([]);

  // Create match form
  const [newMatch, setNewMatch] = useState({
    id: '',
    title: '',
    teamA: '',
    teamB: '',
    oversLimit: 20,
  });

  // Inline edit states
  const [editingMatchId, setEditingMatchId] = useState<string | null>(null);
  const [matchDraft, setMatchDraft] = useState({ title: '', oversLimit: 20 });
  const [editingUserId, setEditingUserId] = useState<string | null>(null);
  const [userDraftName, setUserDraftName] = useState('');
  const [editingBallSeq, setEditingBallSeq] = useState<number | null>(null);
  const [ballDraftCommentary, setBallDraftCommentary] = useState('');
  const [wicketType, setWicketType] = useState<'caught' | 'bowled' | 'lbw' | 'runout'>('caught');

  const notify = (type: 'ok' | 'err', text: string) => {
    setBanner({ type, text });
    window.setTimeout(() => setBanner(null), 4000);
  };

  const authHeaders = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${token}`,
  };

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [ovRes, usersRes, lbRes, chatRes] = await Promise.all([
        fetch(apiUrl('/api/admin/overview'), { headers: { Authorization: `Bearer ${token}` } }),
        fetch(apiUrl('/api/admin/users'), { headers: { Authorization: `Bearer ${token}` } }),
        fetch(apiUrl(`/api/matches/${selectedMatchId}/leaderboard`)),
        fetch(apiUrl(`/api/matches/${selectedMatchId}/chat`)),
      ]);

      if (!ovRes.ok || !usersRes.ok) {
        throw new Error('Admin authorization required or server unreachable.');
      }

      const ovData = (await ovRes.json()) as {
        stats: AdminCounts;
        matches: MatchState[];
        database: string;
        pubsub: string;
        aiProvider?: string;
        redis?: string;
      };
      const usersData = (await usersRes.json()) as { users: User[] };
      const lbData = lbRes.ok ? ((await lbRes.json()) as { leaderboard: LeaderboardEntry[] }) : { leaderboard: [] };
      const chatData = chatRes.ok ? ((await chatRes.json()) as { messages: ChatMessage[] }) : { messages: [] };

      setCounts(ovData.stats);
      setMatches(ovData.matches || []);
      setDbMeta({
        database: ovData.database,
        pubsub: ovData.pubsub,
        aiProvider: ovData.aiProvider || 'fallback',
        redis: ovData.redis || 'disabled',
      });
      setUsers(usersData.users || []);
      setLeaderboard(lbData.leaderboard || []);
      setChatMessages(chatData.messages || []);

      const active =
        ovData.matches.find((m) => m.id === selectedMatchId) || ovData.matches[0];
      if (active) {
        const since = Math.max(0, (active.lastSeq || 0) - 25);
        const bRes = await fetch(apiUrl(`/api/matches/${active.id}/balls?since=${since}`));
        if (bRes.ok) {
          const bData = (await bRes.json()) as { balls: Ball[] };
          setBalls((bData.balls || []).reverse());
        }
      }
    } catch (err) {
      notify('err', (err as Error).message);
    } finally {
      setLoading(false);
    }
  }, [token, selectedMatchId]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const activeMatch = matches.find((m) => m.id === selectedMatchId) || matches[0] || null;

  async function emitCustomBall(payload: Record<string, unknown>, label: string) {
    if (!activeMatch) return;
    setBusy(true);
    try {
      const res = await fetch(apiUrl(`/api/matches/${activeMatch.id}/simulate`), {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to emit ball');
      notify('ok', `Recorded ${label} (Seq #${data.ball?.seq}) on ${activeMatch.id}`);
      await loadAll();
      onMatchMutated();
    } catch (err) {
      notify('err', (err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveBallCommentary(seq: number) {
    if (!activeMatch) return;
    setBusy(true);
    try {
      const res = await fetch(apiUrl(`/api/admin/matches/${activeMatch.id}/balls/${seq}`), {
        method: 'PATCH',
        headers: authHeaders,
        body: JSON.stringify({ commentary: ballDraftCommentary }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to update commentary');
      setEditingBallSeq(null);
      notify('ok', `Updated commentary for ball #${seq}`);
      await loadAll();
      onMatchMutated();
    } catch (err) {
      notify('err', (err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteBall(seq: number) {
    if (!activeMatch) return;
    if (!window.confirm(`Delete delivery #${seq} from "${activeMatch.id}"?`)) return;
    setBusy(true);
    try {
      const res = await fetch(apiUrl(`/api/admin/matches/${activeMatch.id}/balls/${seq}`), {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to delete ball');
      notify('ok', `Deleted delivery #${seq}`);
      await loadAll();
      onMatchMutated();
    } catch (err) {
      notify('err', (err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function handleCreateMatch(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await fetch(apiUrl('/api/admin/matches'), {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify(newMatch),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not create match');
      setNewMatch({ id: '', title: '', teamA: '', teamB: '', oversLimit: 20 });
      notify('ok', `Created match "${data.match.id}"`);
      await loadAll();
    } catch (err) {
      notify('err', (err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function handlePatchMatch(matchId: string, patch: Record<string, unknown>, msg: string) {
    setBusy(true);
    try {
      const res = await fetch(apiUrl(`/api/admin/matches/${matchId}`), {
        method: 'PATCH',
        headers: authHeaders,
        body: JSON.stringify(patch),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to update match');
      setEditingMatchId(null);
      notify('ok', msg);
      await loadAll();
      onMatchMutated();
    } catch (err) {
      notify('err', (err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function handleResetMatch(matchId: string) {
    if (!window.confirm(`Reset "${matchId}" to a fresh Innings 1 (0/0) cycle?`)) return;
    setBusy(true);
    try {
      const res = await fetch(apiUrl(`/api/admin/matches/${matchId}/reset`), {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to reset match');
      notify('ok', `Reset match "${matchId}" to cycle #${data.match.cycle}`);
      await loadAll();
      onMatchMutated();
    } catch (err) {
      notify('err', (err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteMatch(matchId: string) {
    if (!window.confirm(`Permanently delete match "${matchId}" and all its data?`)) return;
    setBusy(true);
    try {
      const res = await fetch(apiUrl(`/api/admin/matches/${matchId}`), {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to delete match');
      if (selectedMatchId === matchId) setSelectedMatchId('demo');
      notify('ok', `Deleted match "${matchId}"`);
      await loadAll();
    } catch (err) {
      notify('err', (err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function handleUpdateUser(userId: string, patch: { name?: string; role?: 'fan' | 'admin' }) {
    setBusy(true);
    try {
      const res = await fetch(apiUrl(`/api/admin/users/${userId}`), {
        method: 'PATCH',
        headers: authHeaders,
        body: JSON.stringify(patch),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to update user');
      setEditingUserId(null);
      notify('ok', `Updated user ${data.user.email}`);
      await loadAll();
    } catch (err) {
      notify('err', (err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteUser(u: User) {
    if (!window.confirm(`Delete user "${u.name}" (${u.email}) and their predictions/chat?`)) return;
    setBusy(true);
    try {
      const res = await fetch(apiUrl(`/api/admin/users/${u.id}`), {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to delete user');
      notify('ok', `Deleted user ${u.email}`);
      await loadAll();
      onMatchMutated();
    } catch (err) {
      notify('err', (err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function handleClearLeaderboard(userId?: string, label = 'entire leaderboard') {
    if (!activeMatch) return;
    if (!window.confirm(`Clear ${label} for match "${activeMatch.id}"?`)) return;
    setBusy(true);
    try {
      const q = userId ? `?userId=${encodeURIComponent(userId)}` : '';
      const res = await fetch(apiUrl(`/api/admin/matches/${activeMatch.id}/predictions${q}`), {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to clear predictions');
      notify('ok', `Removed ${data.removed} prediction(s)`);
      await loadAll();
      onMatchMutated();
    } catch (err) {
      notify('err', (err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteChat(id: number) {
    setBusy(true);
    try {
      const res = await fetch(
        apiUrl(`/api/admin/chat/${id}?matchId=${encodeURIComponent(selectedMatchId)}`),
        { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } }
      );
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to delete message');
      notify('ok', `Removed chat message #${id}`);
      await loadAll();
      onMatchMutated();
    } catch (err) {
      notify('err', (err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="admin-shell" aria-label="Admin Control Room">
      <div className="admin-banner">
        <div className="admin-banner-left">
          <div className="admin-shield">
            <Shield size={18} />
          </div>
          <div>
            <div className="admin-eyebrow">
              CONTROL ROOM · {dbMeta.database.toUpperCase() || 'DB'} · AI:{' '}
              {dbMeta.aiProvider.toUpperCase() || 'FALLBACK'} · REDIS:{' '}
              {dbMeta.redis.toUpperCase() || 'OFF'}
            </div>
            <h2 className="admin-title">Administrator Dashboard</h2>
          </div>
        </div>

        <div className="admin-banner-actions">
          <button type="button" className="btn" onClick={loadAll} disabled={loading || busy}>
            <RefreshCw size={14} /> Refresh
          </button>
        </div>
      </div>

      {/* KPI Row */}
      <div className="admin-kpi-grid">
        <div className="admin-kpi">
          <div className="kpi-label">Matches</div>
          <div className="admin-kpi-val">{counts?.totalMatches ?? '—'}</div>
        </div>
        <div className="admin-kpi">
          <div className="kpi-label">Users (Fans / Admins)</div>
          <div className="admin-kpi-val">
            {counts ? `${counts.totalUsers} (${counts.totalFans}/${counts.totalAdmins})` : '—'}
          </div>
        </div>
        <div className="admin-kpi">
          <div className="kpi-label">Deliveries</div>
          <div className="admin-kpi-val">{counts?.totalBalls ?? '—'}</div>
        </div>
        <div className="admin-kpi">
          <div className="kpi-label">Predictions</div>
          <div className="admin-kpi-val">{counts?.totalPredictions ?? '—'}</div>
        </div>
        <div className="admin-kpi">
          <div className="kpi-label">Chat Messages</div>
          <div className="admin-kpi-val">{counts?.totalChatMessages ?? '—'}</div>
        </div>
      </div>

      {banner && (
        <div
          className={`alert ${banner.type === 'ok' ? 'alert-success' : 'alert-error'}`}
          role="status"
          style={{ marginTop: 12 }}
        >
          {banner.text}
        </div>
      )}

      {/* Admin Navigation */}
      <div className="admin-tabs" role="tablist" aria-label="Admin sections">
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'scoring'}
          className={`admin-tab ${tab === 'scoring' ? 'active' : ''}`}
          onClick={() => setTab('scoring')}
        >
          <Zap size={15} /> Live Scoring
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'matches'}
          className={`admin-tab ${tab === 'matches' ? 'active' : ''}`}
          onClick={() => setTab('matches')}
        >
          <Activity size={15} /> Matches
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'users'}
          className={`admin-tab ${tab === 'users' ? 'active' : ''}`}
          onClick={() => setTab('users')}
        >
          <Users size={15} /> Users ({users.length})
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'leaderboard'}
          className={`admin-tab ${tab === 'leaderboard' ? 'active' : ''}`}
          onClick={() => setTab('leaderboard')}
        >
          <Trophy size={15} /> Leaderboard
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'chat'}
          className={`admin-tab ${tab === 'chat' ? 'active' : ''}`}
          onClick={() => setTab('chat')}
        >
          <MessageSquare size={15} /> Chat Mod ({chatMessages.length})
        </button>
      </div>

      {/* Match selector used by Scoring, Leaderboard, Chat */}
      {(tab === 'scoring' || tab === 'leaderboard' || tab === 'chat') && matches.length > 0 && (
        <div className="admin-match-bar">
          <label htmlFor="admin-match-select" className="meta-text" style={{ fontWeight: 600 }}>
            Active Match:
          </label>
          <select
            id="admin-match-select"
            className="admin-select"
            value={selectedMatchId}
            onChange={(e) => setSelectedMatchId(e.target.value)}
          >
            {matches.map((m) => (
              <option key={m.id} value={m.id}>
                {m.id} — {m.title} ({m.status.toUpperCase()})
              </option>
            ))}
          </select>
          {activeMatch && (
            <span className="admin-score-pill">
              {activeMatch.battingTeam} {activeMatch.runs}/{activeMatch.wickets} ({activeMatch.overs} ov) ·{' '}
              <strong style={{ color: activeMatch.status === 'live' ? 'var(--green)' : 'var(--gold)' }}>
                {activeMatch.status.toUpperCase()}
              </strong>
            </span>
          )}
        </div>
      )}

      {/* TAB 1: LIVE SCORING & BALL CONTROLS */}
      {tab === 'scoring' && activeMatch && (
        <div className="card" style={{ marginTop: 14 }}>
          <div className="section-header">
            <div>
              <h3 className="card-heading">Manual Delivery Pad · {activeMatch.id}</h3>
              <div className="meta-text">
                Inject live balls immediately into the feed, scoreboard, and prediction scorer
              </div>
            </div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button
                type="button"
                className="btn"
                disabled={busy}
                onClick={() =>
                  handlePatchMatch(
                    activeMatch.id,
                    { status: activeMatch.status === 'live' ? 'paused' : 'live' },
                    `Match "${activeMatch.id}" is now ${activeMatch.status === 'live' ? 'paused' : 'live'}`
                  )
                }
              >
                {activeMatch.status === 'live' ? (
                  <>
                    <Pause size={14} /> Pause Sim
                  </>
                ) : (
                  <>
                    <Play size={14} /> Resume Sim
                  </>
                )}
              </button>
              <button
                type="button"
                className="btn"
                disabled={busy}
                onClick={() => handleResetMatch(activeMatch.id)}
              >
                <RotateCcw size={14} /> Reset Match
              </button>
            </div>
          </div>

          <div className="admin-ball-pad">
            {[0, 1, 2, 3].map((r) => (
              <button
                key={r}
                type="button"
                className="btn pad-btn"
                disabled={busy}
                onClick={() => emitCustomBall({ batRuns: r, extraType: null, isWicket: false }, `${r} run(s)`)}
              >
                {r === 0 ? 'Dot (0)' : `+${r}`}
              </button>
            ))}
            <button
              type="button"
              className="btn pad-btn pad-four"
              disabled={busy}
              onClick={() => emitCustomBall({ batRuns: 4, extraType: null, isWicket: false }, 'FOUR (4)')}
            >
              FOUR (4)
            </button>
            <button
              type="button"
              className="btn pad-btn pad-six"
              disabled={busy}
              onClick={() => emitCustomBall({ batRuns: 6, extraType: null, isWicket: false }, 'SIX (6)')}
            >
              SIX (6)
            </button>
            <button
              type="button"
              className="btn pad-btn pad-extra"
              disabled={busy}
              onClick={() =>
                emitCustomBall({ batRuns: 0, extraRuns: 1, extraType: 'wide', isWicket: false }, 'Wide')
              }
            >
              Wide (+1)
            </button>
            <button
              type="button"
              className="btn pad-btn pad-extra"
              disabled={busy}
              onClick={() =>
                emitCustomBall({ batRuns: 0, extraRuns: 1, extraType: 'noball', isWicket: false }, 'No-Ball')
              }
            >
              No-Ball (+1)
            </button>
            <button
              type="button"
              className="btn btn-primary pad-btn"
              disabled={busy}
              onClick={() =>
                emitCustomBall({ batRuns: 0, extraType: null, isWicket: true, wicketType }, `WICKET (${wicketType})`)
              }
            >
              WICKET
            </button>
            <select
              aria-label="Wicket type"
              className="admin-select"
              value={wicketType}
              onChange={(e) => setWicketType(e.target.value as 'caught' | 'bowled' | 'lbw' | 'runout')}
            >
              <option value="caught">Caught</option>
              <option value="bowled">Bowled</option>
              <option value="lbw">LBW</option>
              <option value="runout">Run Out</option>
            </select>
            <button
              type="button"
              className="btn pad-btn"
              disabled={busy}
              onClick={() => emitCustomBall({}, 'Random Delivery')}
            >
              <Zap size={14} /> Random
            </button>
          </div>

          <h4 style={{ margin: '20px 0 10px', fontSize: 15 }}>Recent Deliveries (Edit / Delete)</h4>
          {balls.length === 0 ? (
            <div className="empty-state">No deliveries recorded yet for this match.</div>
          ) : (
            <div className="admin-table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Seq</th>
                    <th>Over</th>
                    <th>Event</th>
                    <th>Commentary</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {balls.map((b) => (
                    <tr key={b.seq}>
                      <td>#{b.seq}</td>
                      <td>{b.overDisplay}</td>
                      <td>
                        <span className={getBallPillClass(b)}>{formatBallBadge(b)}</span>
                      </td>
                      <td style={{ minWidth: 240 }}>
                        {editingBallSeq === b.seq ? (
                          <div style={{ display: 'flex', gap: 6 }}>
                            <input
                              className="input"
                              style={{ minHeight: 34 }}
                              value={ballDraftCommentary}
                              onChange={(e) => setBallDraftCommentary(e.target.value)}
                            />
                            <button
                              type="button"
                              className="btn btn-primary btn-icon"
                              style={{ minHeight: 34 }}
                              onClick={() => handleSaveBallCommentary(b.seq)}
                              aria-label="Save commentary"
                            >
                              <Check size={14} />
                            </button>
                            <button
                              type="button"
                              className="btn btn-icon"
                              style={{ minHeight: 34 }}
                              onClick={() => setEditingBallSeq(null)}
                              aria-label="Cancel edit"
                            >
                              <X size={14} />
                            </button>
                          </div>
                        ) : (
                          <span>
                            {b.commentary || `${b.bowler} to ${b.batsman}: ${b.runs} run(s)`}
                          </span>
                        )}
                      </td>
                      <td>
                        <div style={{ display: 'flex', gap: 6 }}>
                          <button
                            type="button"
                            className="btn btn-icon"
                            style={{ minHeight: 32, minWidth: 32 }}
                            onClick={() => {
                              setEditingBallSeq(b.seq);
                              setBallDraftCommentary(b.commentary || '');
                            }}
                            aria-label={`Edit ball ${b.seq}`}
                          >
                            <Edit3 size={14} />
                          </button>
                          <button
                            type="button"
                            className="btn btn-icon admin-btn-danger"
                            style={{ minHeight: 32, minWidth: 32 }}
                            onClick={() => handleDeleteBall(b.seq)}
                            aria-label={`Delete ball ${b.seq}`}
                          >
                            <Trash2 size={14} />
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* TAB 2: MATCHES MANAGEMENT */}
      {tab === 'matches' && (
        <div className="admin-two-col">
          <div className="card">
            <h3 className="card-heading" style={{ marginBottom: 12 }}>
              <Plus size={16} color="var(--red)" /> Create Match
            </h3>
            <form onSubmit={handleCreateMatch} className="auth-form">
              <div className="field">
                <label htmlFor="m-id">Match ID (slug)</label>
                <input
                  id="m-id"
                  className="input"
                  placeholder="e.g. ipl-final"
                  required
                  value={newMatch.id}
                  onChange={(e) => setNewMatch({ ...newMatch, id: e.target.value })}
                />
              </div>
              <div className="field">
                <label htmlFor="m-title">Title (optional)</label>
                <input
                  id="m-title"
                  className="input"
                  placeholder="India vs England · T20"
                  value={newMatch.title}
                  onChange={(e) => setNewMatch({ ...newMatch, title: e.target.value })}
                />
              </div>
              <div className="input-row">
                <div className="field" style={{ flex: 1 }}>
                  <label htmlFor="m-a">Team A</label>
                  <input
                    id="m-a"
                    className="input"
                    placeholder="India"
                    required
                    value={newMatch.teamA}
                    onChange={(e) => setNewMatch({ ...newMatch, teamA: e.target.value })}
                  />
                </div>
                <div className="field" style={{ flex: 1 }}>
                  <label htmlFor="m-b">Team B</label>
                  <input
                    id="m-b"
                    className="input"
                    placeholder="England"
                    required
                    value={newMatch.teamB}
                    onChange={(e) => setNewMatch({ ...newMatch, teamB: e.target.value })}
                  />
                </div>
              </div>
              <div className="field">
                <label htmlFor="m-overs">Overs Limit</label>
                <input
                  id="m-overs"
                  type="number"
                  min={1}
                  max={50}
                  className="input"
                  value={newMatch.oversLimit}
                  onChange={(e) => setNewMatch({ ...newMatch, oversLimit: Number(e.target.value) })}
                />
              </div>
              <button type="submit" className="btn btn-primary" disabled={busy}>
                <Plus size={15} /> Create Match
              </button>
            </form>
          </div>

          <div className="card">
            <h3 className="card-heading" style={{ marginBottom: 12 }}>All Matches</h3>
            <div className="admin-table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>ID</th>
                    <th>Match</th>
                    <th>Score</th>
                    <th>Status</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {matches.map((m) => (
                    <tr key={m.id}>
                      <td>
                        <code>{m.id}</code>
                      </td>
                      <td>
                        {editingMatchId === m.id ? (
                          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                            <input
                              className="input"
                              style={{ minHeight: 34, minWidth: 160 }}
                              value={matchDraft.title}
                              onChange={(e) =>
                                setMatchDraft({ ...matchDraft, title: e.target.value })
                              }
                            />
                            <input
                              type="number"
                              min={1}
                              max={50}
                              className="input"
                              style={{ minHeight: 34, width: 70 }}
                              value={matchDraft.oversLimit}
                              onChange={(e) =>
                                setMatchDraft({
                                  ...matchDraft,
                                  oversLimit: Number(e.target.value),
                                })
                              }
                            />
                            <button
                              type="button"
                              className="btn btn-primary btn-icon"
                              style={{ minHeight: 34 }}
                              onClick={() =>
                                handlePatchMatch(m.id, matchDraft, `Updated match "${m.id}"`)
                              }
                            >
                              <Check size={14} />
                            </button>
                            <button
                              type="button"
                              className="btn btn-icon"
                              style={{ minHeight: 34 }}
                              onClick={() => setEditingMatchId(null)}
                            >
                              <X size={14} />
                            </button>
                          </div>
                        ) : (
                          <div>
                            <strong>{m.title}</strong>
                            <div className="meta-text">
                              {m.oversLimit} ov · Cycle #{m.cycle}
                            </div>
                          </div>
                        )}
                      </td>
                      <td>
                        {m.runs}/{m.wickets} ({m.overs})
                      </td>
                      <td>
                        <select
                          aria-label={`Status for ${m.id}`}
                          className="admin-select"
                          value={m.status}
                          onChange={(e) =>
                            handlePatchMatch(
                              m.id,
                              { status: e.target.value },
                              `Set "${m.id}" to ${e.target.value}`
                            )
                          }
                        >
                          <option value="live">live</option>
                          <option value="paused">paused</option>
                          <option value="completed">completed</option>
                        </select>
                      </td>
                      <td>
                        <div style={{ display: 'flex', gap: 6 }}>
                          <button
                            type="button"
                            className="btn btn-icon"
                            style={{ minHeight: 32, minWidth: 32 }}
                            title="Edit Match"
                            onClick={() => {
                              setEditingMatchId(m.id);
                              setMatchDraft({ title: m.title, oversLimit: m.oversLimit });
                            }}
                          >
                            <Edit3 size={14} />
                          </button>
                          <button
                            type="button"
                            className="btn btn-icon"
                            style={{ minHeight: 32, minWidth: 32 }}
                            title="Reset Match"
                            onClick={() => handleResetMatch(m.id)}
                          >
                            <RotateCcw size={14} />
                          </button>
                          <button
                            type="button"
                            className="btn btn-icon admin-btn-danger"
                            style={{ minHeight: 32, minWidth: 32 }}
                            title={m.id === 'demo' ? 'Default demo match is protected' : 'Delete Match'}
                            disabled={m.id === 'demo'}
                            onClick={() => handleDeleteMatch(m.id)}
                          >
                            <Trash2 size={14} />
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 3: USER MANAGEMENT */}
      {tab === 'users' && (
        <div className="card" style={{ marginTop: 14 }}>
          <div className="section-header">
            <div>
              <h3 className="card-heading">User Management</h3>
              <div className="meta-text">
                Promote/demote roles, rename accounts, or remove fans (cascades predictions &amp; chat)
              </div>
            </div>
          </div>
          <div className="admin-table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>User</th>
                  <th>Email</th>
                  <th>Auth</th>
                  <th>Role</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {users.map((u) => {
                  const isSelf = u.id === currentUser.id;
                  return (
                    <tr key={u.id}>
                      <td>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                          {u.avatar ? (
                            <img
                              src={u.avatar}
                              alt=""
                              className="topbar-avatar"
                              referrerPolicy="no-referrer"
                            />
                          ) : (
                            <span
                              className="topbar-avatar topbar-initials"
                              style={{ background: getAvatarColor(u.name) }}
                            >
                              {getInitials(u.name)}
                            </span>
                          )}
                          {editingUserId === u.id ? (
                            <div style={{ display: 'flex', gap: 6 }}>
                              <input
                                className="input"
                                style={{ minHeight: 32, width: 140 }}
                                value={userDraftName}
                                onChange={(e) => setUserDraftName(e.target.value)}
                              />
                              <button
                                type="button"
                                className="btn btn-primary btn-icon"
                                style={{ minHeight: 32, minWidth: 32 }}
                                onClick={() => handleUpdateUser(u.id, { name: userDraftName })}
                              >
                                <Check size={14} />
                              </button>
                              <button
                                type="button"
                                className="btn btn-icon"
                                style={{ minHeight: 32, minWidth: 32 }}
                                onClick={() => setEditingUserId(null)}
                              >
                                <X size={14} />
                              </button>
                            </div>
                          ) : (
                            <span>
                              <strong>{u.name}</strong>
                              {isSelf && <span className="admin-role-pill" style={{ marginLeft: 6 }}>YOU</span>}
                            </span>
                          )}
                        </div>
                      </td>
                      <td>{u.email}</td>
                      <td>
                        <span className="tag">{u.provider || 'local'}</span>
                      </td>
                      <td>
                        <select
                          aria-label={`Role for ${u.email}`}
                          className="admin-select"
                          value={u.role}
                          disabled={isSelf}
                          onChange={(e) =>
                            handleUpdateUser(u.id, { role: e.target.value as 'fan' | 'admin' })
                          }
                        >
                          <option value="fan">fan</option>
                          <option value="admin">admin</option>
                        </select>
                      </td>
                      <td>
                        <div style={{ display: 'flex', gap: 6 }}>
                          <button
                            type="button"
                            className="btn btn-icon"
                            style={{ minHeight: 32, minWidth: 32 }}
                            title="Rename User"
                            onClick={() => {
                              setEditingUserId(u.id);
                              setUserDraftName(u.name);
                            }}
                          >
                            <Edit3 size={14} />
                          </button>
                          <button
                            type="button"
                            className="btn btn-icon admin-btn-danger"
                            style={{ minHeight: 32, minWidth: 32 }}
                            title={isSelf ? 'Cannot delete yourself' : 'Delete User'}
                            disabled={isSelf}
                            onClick={() => handleDeleteUser(u)}
                          >
                            <Trash2 size={14} />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 4: LEADERBOARD CONTROL */}
      {tab === 'leaderboard' && (
        <div className="card" style={{ marginTop: 14 }}>
          <div className="section-header">
            <div>
              <h3 className="card-heading">Live Leaderboard Control</h3>
              <div className="meta-text">Inspect rankings or clear predictions for {selectedMatchId}</div>
            </div>
            <button
              type="button"
              className="btn admin-btn-danger"
              disabled={busy || leaderboard.length === 0}
              onClick={() => handleClearLeaderboard()}
            >
              <Trash2 size={14} /> Reset Leaderboard
            </button>
          </div>
          {leaderboard.length === 0 ? (
            <div className="empty-state">No predictions scored yet for this match.</div>
          ) : (
            <div className="admin-table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Rank</th>
                    <th>Fan</th>
                    <th>Points</th>
                    <th>Exact Hits</th>
                    <th>Predictions</th>
                    <th>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {leaderboard.map((row, idx) => (
                    <tr key={row.userId}>
                      <td>
                        <span
                          className={
                            idx < 3 ? `rank-badge rank-${idx + 1}` : 'rank-badge'
                          }
                        >
                          {idx + 1}
                        </span>
                      </td>
                      <td>
                        <strong>{row.name}</strong>
                      </td>
                      <td>
                        <strong>{row.points}</strong>
                      </td>
                      <td>{row.exactHits}</td>
                      <td>{row.totalPredictions}</td>
                      <td>
                        <button
                          type="button"
                          className="btn btn-icon admin-btn-danger"
                          style={{ minHeight: 32, minWidth: 32 }}
                          title="Clear this fan's predictions"
                          onClick={() => handleClearLeaderboard(row.userId, `${row.name}'s predictions`)}
                        >
                          <Trash2 size={14} />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* TAB 5: CHAT MODERATION */}
      {tab === 'chat' && (
        <div className="card" style={{ marginTop: 14 }}>
          <div className="section-header">
            <div>
              <h3 className="card-heading">Chat Moderation</h3>
              <div className="meta-text">Delete spam or abusive messages from {selectedMatchId}</div>
            </div>
          </div>
          {chatMessages.length === 0 ? (
            <div className="empty-state">No chat messages in this match yet.</div>
          ) : (
            <div className="admin-table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Author</th>
                    <th>Message</th>
                    <th>Time</th>
                    <th>Delete</th>
                  </tr>
                </thead>
                <tbody>
                  {chatMessages.map((m) => (
                    <tr key={m.id}>
                      <td>
                        <strong>{m.userName}</strong>
                        <span className="tag" style={{ marginLeft: 6 }}>
                          {m.userRole}
                        </span>
                      </td>
                      <td>{m.text}</td>
                      <td className="meta-text">
                        {new Date(m.createdAt).toLocaleTimeString([], {
                          hour: '2-digit',
                          minute: '2-digit',
                        })}
                      </td>
                      <td>
                        <button
                          type="button"
                          className="btn btn-icon admin-btn-danger"
                          style={{ minHeight: 32, minWidth: 32 }}
                          onClick={() => handleDeleteChat(m.id)}
                          aria-label={`Delete message ${m.id}`}
                        >
                          <Trash2 size={14} />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
