import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Activity, MessageSquare, Sparkles, Trophy } from 'lucide-react';
import TopBar from './components/TopBar';
import Scoreboard from './components/Scoreboard';
import CommentaryFeed from './components/CommentaryFeed';
import PredictionsPanel from './components/PredictionsPanel';
import FanChat from './components/FanChat';
import AskMatchPanel from './components/AskMatchPanel';
import Sidebar from './components/Sidebar';
import BottomNav from './components/BottomNav';
import AuthModal from './components/AuthModal';
import AdminDashboard from './components/AdminDashboard';
import { apiUrl, wsUrl as buildWsUrl } from './utils/config';
import type {
  AuthFormState,
  Ball,
  Bucket,
  ChatMessage,
  LeaderboardEntry,
  MatchState,
  MatchStats,
  Prediction,
  TabId,
  User,
  WsStatus,
} from './types';

const MATCH_ID = 'demo';

export default function App() {
  const [match, setMatch] = useState<MatchState | null>(null);
  const [stats, setStats] = useState<MatchStats | null>(null);
  const [balls, setBalls] = useState<Ball[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [wsStatus, setWsStatus] = useState<WsStatus>('connecting');
  const [activeTab, setActiveTab] = useState<TabId>('commentary');
  const [serverMode, setServerMode] = useState<'realtime' | 'serverless'>('realtime');

  const [token, setToken] = useState<string>(() => localStorage.getItem('kb_token') || '');
  const [user, setUser] = useState<User | null>(() => {
    try {
      return JSON.parse(localStorage.getItem('kb_user') || 'null') as User | null;
    } catch {
      return null;
    }
  });
  const [viewMode, setViewMode] = useState<'broadcast' | 'admin'>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem('kb_user') || 'null') as User | null;
      return saved?.role === 'admin' ? 'admin' : 'broadcast';
    } catch {
      return 'broadcast';
    }
  });
  const [authModal, setAuthModal] = useState(false);
  const [authMode, setAuthMode] = useState<'login' | 'signup'>('login');
  const [authForm, setAuthForm] = useState<AuthFormState>({ name: '', email: '', password: '' });
  const [authError, setAuthError] = useState('');
  const [authBusy, setAuthBusy] = useState(false);
  const [googleClientId, setGoogleClientId] = useState<string | null>(null);

  const [selectedBucket, setSelectedBucket] = useState<Bucket>('6-10');
  const [myPredictions, setMyPredictions] = useState<Prediction[]>([]);
  const [leaderboard, setLeaderboard] = useState<LeaderboardEntry[]>([]);
  const [predFeedback, setPredFeedback] = useState({ type: '', text: '' });
  const [predSubmitting, setPredSubmitting] = useState(false);

  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([]);
  const [chatText, setChatText] = useState('');
  const [chatError, setChatError] = useState('');
  const [chatSending, setChatSending] = useState(false);
  const [recentChatTimestamps, setRecentChatTimestamps] = useState<number[]>([]);

  const [askQuestion, setAskQuestion] = useState('');
  const [askAnswer, setAskAnswer] = useState('');
  const [askError, setAskError] = useState('');
  const [askLoading, setAskLoading] = useState(false);
  const [listening, setListening] = useState(false);

  const [notifyEnabled, setNotifyEnabled] = useState(false);

  const lastSeqRef = useRef(0);
  const wsRef = useRef<WebSocket | null>(null);
  const reconnectTimerRef = useRef<number | null>(null);

  const authHeaders = useMemo<Record<string, string>>(
    () => (token ? { Authorization: `Bearer ${token}` } : {}),
    [token]
  );

  useEffect(() => {
    if (recentChatTimestamps.length === 0) return undefined;
    const timer = window.setInterval(() => {
      const now = Date.now();
      setRecentChatTimestamps((prev) => prev.filter((ts) => now - ts < 10_000));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [recentChatTimestamps.length]);

  const remainingChatQuota = Math.max(0, 5 - recentChatTimestamps.length);

  const refreshMatchAndStats = useCallback(async () => {
    try {
      const res = await fetch(apiUrl(`/api/matches/${MATCH_ID}`));
      if (res.ok) {
        const data = (await res.json()) as { match?: MatchState; stats?: MatchStats };
        if (data.match) setMatch(data.match);
        if (data.stats) setStats(data.stats);
      }
    } catch {
      // ignore offline
    }
  }, []);

  const fetchLeaderboard = useCallback(async () => {
    try {
      const res = await fetch(apiUrl(`/api/matches/${MATCH_ID}/leaderboard`));
      if (res.ok) {
        const data = (await res.json()) as { leaderboard?: LeaderboardEntry[] };
        setLeaderboard(data.leaderboard || []);
      }
    } catch {
      // ignore
    }
  }, []);

  const fetchChat = useCallback(async () => {
    try {
      const res = await fetch(apiUrl(`/api/matches/${MATCH_ID}/chat`));
      if (res.ok) {
        const data = (await res.json()) as { messages?: ChatMessage[] };
        setChatMessages(data.messages || []);
      }
    } catch {
      // ignore
    }
  }, []);

  const fetchMyPredictions = useCallback(async () => {
    if (!token) {
      setMyPredictions([]);
      return;
    }
    try {
      const res = await fetch(apiUrl(`/api/matches/${MATCH_ID}/predictions`), {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.ok) {
        const data = (await res.json()) as { predictions?: Prediction[] };
        setMyPredictions(data.predictions || []);
      }
    } catch {
      // ignore
    }
  }, [token]);

  const applyIncomingBall = useCallback(
    (msg: Ball) => {
      if (msg.seq <= lastSeqRef.current) return;
      lastSeqRef.current = msg.seq;

      setBalls((prev) => {
        if (prev.some((b) => b.seq === msg.seq)) return prev;
        return [msg, ...prev].slice(0, 80);
      });
      setMatch((prev) =>
        prev
          ? {
              ...prev,
              runs: msg.totalRuns,
              wickets: msg.totalWickets,
              legalBalls: msg.totalLegalBalls,
              overs: msg.overs,
              runRate: msg.runRate,
              currentInnings: msg.innings,
              startedOver: msg.over,
              nextPredictableOver: Math.min(prev.oversLimit || 20, msg.over + 1),
              lastSeq: msg.seq,
              latestBall: msg,
              recentBalls: [...(prev.recentBalls || []), msg].slice(-12),
            }
          : prev
      );

      if (
        msg.isWicket &&
        notifyEnabled &&
        'Notification' in window &&
        Notification.permission === 'granted'
      ) {
        new Notification('WICKET! Krikbuzz Live', {
          body: `${msg.dismissedPlayer || msg.batsman} is out (${msg.wicketType})! Score: ${msg.totalRuns}/${msg.totalWickets} (${msg.overs} ov)`,
        });
      }
    },
    [notifyEnabled]
  );

  const fetchInitialData = useCallback(async (attempt = 0) => {
    try {
      setLoadError('');
      const [healthRes, matchRes, lbRes, chatRes] = await Promise.all([
        fetch(apiUrl('/api/health')).catch(() => null),
        fetch(apiUrl(`/api/matches/${MATCH_ID}`)),
        fetch(apiUrl(`/api/matches/${MATCH_ID}/leaderboard`)),
        fetch(apiUrl(`/api/matches/${MATCH_ID}/chat`)),
      ]);

      if (healthRes && healthRes.ok) {
        const healthData = (await healthRes.json()) as { mode?: string };
        if (healthData.mode === 'serverless') {
          setServerMode('serverless');
        }
      }

      if (matchRes.status === 404) {
        throw new Error('Backend API endpoint (/api/matches/demo) not found.');
      }

      if (!matchRes.ok) {
        throw new Error('RETRYABLE');
      }

      const matchData = (await matchRes.json()) as { match: MatchState; stats: MatchStats };
      const lbData = lbRes.ok
        ? ((await lbRes.json()) as { leaderboard?: LeaderboardEntry[] })
        : { leaderboard: [] };
      const chatData = chatRes.ok
        ? ((await chatRes.json()) as { messages?: ChatMessage[] })
        : { messages: [] };

      const lastSeq = matchData.match?.lastSeq || 0;
      const startSince = Math.max(0, lastSeq - 60);
      const ballsRes = await fetch(apiUrl(`/api/matches/${MATCH_ID}/balls?since=${startSince}`));
      const ballsData = ballsRes.ok
        ? ((await ballsRes.json()) as { balls?: Ball[] })
        : { balls: [] };

      setMatch(matchData.match);
      setStats(matchData.stats || null);
      const initialBalls = ballsData.balls || [];
      setBalls(initialBalls.slice(-60).reverse());
      if (initialBalls.length > 0) {
        lastSeqRef.current = initialBalls[initialBalls.length - 1].seq;
      } else {
        lastSeqRef.current = lastSeq;
      }
      setLeaderboard(lbData.leaderboard || []);
      setChatMessages(chatData.messages || []);
      setLoading(false);
    } catch (err) {
      const msg = (err as Error)?.message;
      if (attempt < 2 && msg === 'RETRYABLE') {
        window.setTimeout(() => fetchInitialData(attempt + 1), 800 * (attempt + 1));
        return;
      }
      setLoadError(
        msg && msg !== 'RETRYABLE'
          ? msg
          : 'Could not connect to the match feed. Please check your connection and retry.'
      );
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchInitialData();
  }, [fetchInitialData]);

  useEffect(() => {
    fetch(apiUrl('/api/auth/config'))
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { googleClientId?: string } | null) => {
        if (d?.googleClientId) setGoogleClientId(d.googleClientId);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    fetchMyPredictions();
  }, [fetchMyPredictions]);

  // WebSocket on persistent Node hosts; seamless 2.5s since=<seq> live sync on Vercel serverless
  useEffect(() => {
    if (loading) return undefined;

    let unmounted = false;
    let pollTimer: number | null = null;

    function startPolling() {
      if (unmounted || pollTimer) return;
      setWsStatus('live');
      pollTimer = window.setInterval(async () => {
        if (unmounted) return;
        try {
          const ballsRes = await fetch(
            apiUrl(`/api/matches/${MATCH_ID}/balls?since=${lastSeqRef.current}`)
          );
          if (ballsRes.ok) {
            const data = (await ballsRes.json()) as { balls?: Ball[] };
            const incoming = data.balls || [];
            if (incoming.length > 0) {
              for (const b of incoming) {
                applyIncomingBall(b);
              }
              refreshMatchAndStats();
              fetchLeaderboard();
              fetchMyPredictions();
            }
            setWsStatus('live');
          } else {
            setWsStatus('reconnecting');
          }
          fetchChat();
        } catch {
          setWsStatus('reconnecting');
        }
      }, 2500);
    }

    if (serverMode === 'serverless') {
      startPolling();
      return () => {
        unmounted = true;
        if (pollTimer) window.clearInterval(pollTimer);
      };
    }

    let attempt = 0;

    function connect() {
      if (unmounted) return;
      const since = lastSeqRef.current;
      const url = buildWsUrl(`/ws?matchId=${MATCH_ID}&since=${since}`);
      setWsStatus(attempt === 0 ? 'connecting' : 'reconnecting');

      const ws = new WebSocket(url);
      wsRef.current = ws;

      ws.onopen = () => {
        attempt = 0;
        setWsStatus('live');
      };

      ws.onmessage = (evt) => {
        let msg: any;
        try {
          msg = JSON.parse(evt.data);
        } catch {
          return;
        }

        if (msg.type === 'ball') {
          applyIncomingBall(msg as Ball);
          refreshMatchAndStats();
        } else if (msg.type === 'ball_commentary') {
          setBalls((prev) =>
            prev.map((b) => (b.seq === msg.seq ? { ...b, commentary: msg.commentary } : b))
          );
        } else if (msg.type === 'chat') {
          setChatMessages((prev) => {
            if (prev.some((m) => m.id === msg.message.id)) return prev;
            return [...prev, msg.message as ChatMessage].slice(-60);
          });
        } else if (msg.type === 'prediction_scored') {
          fetchLeaderboard();
          fetchMyPredictions();
        } else if (msg.type === 'chat_deleted') {
          setChatMessages((prev) => prev.filter((m) => m.id !== msg.id));
        } else if (msg.type === 'ball_deleted') {
          setBalls((prev) => prev.filter((b) => b.seq !== msg.seq));
          refreshMatchAndStats();
        } else if (msg.type === 'match_updated' && msg.match) {
          setMatch(msg.match);
          refreshMatchAndStats();
        } else if (msg.type === 'innings_summary') {
          setMatch((prev) =>
            prev
              ? {
                  ...prev,
                  summaries: [...(prev.summaries || []), msg.summary],
                }
              : prev
          );
        }
      };

      ws.onclose = () => {
        if (unmounted) return;
        attempt += 1;
        if (attempt >= 2) {
          startPolling();
          return;
        }
        setWsStatus('reconnecting');
        reconnectTimerRef.current = window.setTimeout(connect, 1000);
      };

      ws.onerror = () => {
        ws.close();
      };
    }

    connect();

    return () => {
      unmounted = true;
      if (reconnectTimerRef.current) window.clearTimeout(reconnectTimerRef.current);
      if (pollTimer) window.clearInterval(pollTimer);
      if (wsRef.current) wsRef.current.close();
    };
  }, [
    loading,
    serverMode,
    applyIncomingBall,
    fetchLeaderboard,
    fetchMyPredictions,
    fetchChat,
    refreshMatchAndStats,
  ]);

  async function handleAuthSubmit(e: React.FormEvent) {
    e.preventDefault();
    setAuthError('');
    setAuthBusy(true);
    try {
      const endpoint = authMode === 'signup' ? '/api/auth/signup' : '/api/auth/login';
      const body =
        authMode === 'signup'
          ? authForm
          : { email: authForm.email, password: authForm.password };
      const res = await fetch(apiUrl(endpoint), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Authentication failed');

      localStorage.setItem('kb_token', data.token);
      localStorage.setItem('kb_user', JSON.stringify(data.user));
      setToken(data.token);
      setUser(data.user);
      setViewMode(data.user?.role === 'admin' ? 'admin' : 'broadcast');
      setAuthModal(false);
      setAuthForm({ name: '', email: '', password: '' });
    } catch (err) {
      setAuthError((err as Error).message);
    } finally {
      setAuthBusy(false);
    }
  }

  const handleGoogleCredential = useCallback(async (credential: string) => {
    setAuthError('');
    setAuthBusy(true);
    try {
      const res = await fetch(apiUrl('/api/auth/google'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ credential }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Google sign-in failed');

      localStorage.setItem('kb_token', data.token);
      localStorage.setItem('kb_user', JSON.stringify(data.user));
      setToken(data.token);
      setUser(data.user);
      setViewMode(data.user?.role === 'admin' ? 'admin' : 'broadcast');
      setAuthModal(false);
      setAuthForm({ name: '', email: '', password: '' });
    } catch (err) {
      setAuthError((err as Error).message);
    } finally {
      setAuthBusy(false);
    }
  }, []);

  function handleLogout() {
    localStorage.removeItem('kb_token');
    localStorage.removeItem('kb_user');
    setToken('');
    setUser(null);
    setViewMode('broadcast');
    setMyPredictions([]);
  }

  async function handlePredict(e: React.FormEvent) {
    e.preventDefault();
    setPredFeedback({ type: '', text: '' });
    if (!token) {
      setAuthModal(true);
      return;
    }
    const targetOver = match?.nextPredictableOver || 1;
    setPredSubmitting(true);
    try {
      const res = await fetch(apiUrl(`/api/matches/${MATCH_ID}/predictions`), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...authHeaders,
        },
        body: JSON.stringify({
          innings: match?.currentInnings || 1,
          over: targetOver,
          bucket: selectedBucket,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        const msg =
          res.status === 409
            ? 'This over is already locked or you have already submitted a prediction.'
            : 'Unable to submit prediction right now. Please try again.';
        throw new Error(data.error || msg);
      }
      setPredFeedback({
        type: 'success',
        text: `Locked in "${selectedBucket}" runs for Innings ${match?.currentInnings || 1}, Over ${targetOver}.`,
      });
      fetchMyPredictions();
    } catch (err) {
      setPredFeedback({ type: 'error', text: (err as Error).message });
    } finally {
      setPredSubmitting(false);
    }
  }

  async function handleChatSend(e: React.FormEvent) {
    e.preventDefault();
    setChatError('');
    if (!token) {
      setAuthModal(true);
      return;
    }
    if (!chatText.trim()) return;
    setChatSending(true);
    try {
      const res = await fetch(apiUrl(`/api/matches/${MATCH_ID}/chat`), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...authHeaders,
        },
        body: JSON.stringify({ text: chatText.trim() }),
      });
      const data = await res.json();
      if (!res.ok) {
        if (res.status === 422) {
          throw new Error(
            'Your message was blocked by AI moderation for violating community guidelines.'
          );
        }
        if (res.status === 429) {
          throw new Error(
            'You are sending messages too quickly. Please wait a few seconds (limit: 5 messages per 10s).'
          );
        }
        throw new Error(data.error || 'Could not send message. Please try again.');
      }
      setChatText('');
      setRecentChatTimestamps((prev) => [...prev, Date.now()]);
      if (data.message) {
        setChatMessages((prev) =>
          prev.some((m) => m.id === data.message.id) ? prev : [...prev, data.message].slice(-60)
        );
      }
    } catch (err) {
      setChatError((err as Error).message);
    } finally {
      setChatSending(false);
    }
  }

  async function handleAskSubmit(e: React.FormEvent | null, overrideQuestion?: string) {
    if (e) e.preventDefault();
    const q = (overrideQuestion ?? askQuestion).trim();
    if (!q) return;
    setAskLoading(true);
    setAskAnswer('');
    setAskError('');
    try {
      const res = await fetch(apiUrl(`/api/matches/${MATCH_ID}/ask`), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ question: q }),
      });
      if (!res.ok) throw new Error('Unable to fetch answer');
      const data = await res.json();
      setAskAnswer(data.answer || 'No answer available.');
    } catch {
      setAskError('Unable to reach the match assistant right now. Please try again.');
    } finally {
      setAskLoading(false);
    }
  }

  function handleVoiceAsk() {
    const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRecognition) {
      setAskError('Voice recognition is not supported in this browser.');
      return;
    }
    const recognition = new SpeechRecognition();
    recognition.lang = 'en-IN';
    recognition.interimResults = false;
    setListening(true);
    recognition.onresult = (event: any) => {
      const transcript = event.results[0][0].transcript;
      setAskQuestion(transcript);
      handleAskSubmit(null, transcript);
    };
    recognition.onerror = () => setListening(false);
    recognition.onend = () => setListening(false);
    recognition.start();
  }

  async function toggleNotifications() {
    if (!('Notification' in window)) return;
    if (!notifyEnabled) {
      const perm = await Notification.requestPermission();
      if (perm === 'granted') setNotifyEnabled(true);
    } else {
      setNotifyEnabled(false);
    }
  }

  const syncAfterAdminChange = useCallback(async () => {
    await Promise.all([refreshMatchAndStats(), fetchLeaderboard(), fetchChat()]);
    try {
      const mRes = await fetch(apiUrl(`/api/matches/${MATCH_ID}`));
      if (mRes.ok) {
        const mData = (await mRes.json()) as { match: MatchState };
        const since = Math.max(0, (mData.match?.lastSeq || 0) - 60);
        const bRes = await fetch(apiUrl(`/api/matches/${MATCH_ID}/balls?since=${since}`));
        if (bRes.ok) {
          const bData = (await bRes.json()) as { balls: Ball[] };
          const list = bData.balls || [];
          setBalls(list.slice(-60).reverse());
          lastSeqRef.current = list.length > 0 ? list[list.length - 1].seq : mData.match.lastSeq;
        }
      }
    } catch {
      // ignore
    }
  }, [refreshMatchAndStats, fetchLeaderboard, fetchChat]);

  if (loading) {
    return (
      <div className="app-shell">
        <div className="skeleton" style={{ height: 60, marginTop: 10, marginBottom: 14 }} />
        <div className="skeleton" style={{ height: 210, marginBottom: 16 }} />
        <div className="skeleton" style={{ height: 340 }} />
      </div>
    );
  }

  if (loadError && !match) {
    return (
      <div className="app-shell">
        <div className="card alert alert-error" style={{ marginTop: 24 }} role="alert">
          {loadError}
          <div style={{ marginTop: 12 }}>
            <button type="button" className="btn btn-primary" onClick={() => fetchInitialData(0)}>
              Retry
            </button>
          </div>
        </div>
      </div>
    );
  }

  const isAdminMode = user?.role === 'admin' && Boolean(token) && viewMode === 'admin';

  return (
    <div className="app-shell">
      <TopBar
        wsStatus={wsStatus}
        notifyEnabled={notifyEnabled}
        onToggleNotifications={toggleNotifications}
        user={user}
        onOpenAuth={() => setAuthModal(true)}
        onLogout={handleLogout}
        viewMode={isAdminMode ? 'admin' : 'broadcast'}
        onToggleAdminView={() => setViewMode((m) => (m === 'admin' ? 'broadcast' : 'admin'))}
      />

      {isAdminMode && user ? (
        <AdminDashboard
          token={token}
          currentUser={user}
          onExitToFanView={() => setViewMode('broadcast')}
          onMatchMutated={syncAfterAdminChange}
        />
      ) : (
        <>
          <Scoreboard match={match} stats={stats} />

          <nav className="desktop-nav" role="tablist" aria-label="Match sections">
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'commentary'}
              className={`nav-tab ${activeTab === 'commentary' ? 'active' : ''}`}
              onClick={() => setActiveTab('commentary')}
            >
              <Activity size={16} /> Commentary
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'predict'}
              className={`nav-tab ${activeTab === 'predict' ? 'active' : ''}`}
              onClick={() => setActiveTab('predict')}
            >
              <Trophy size={16} /> Predict &amp; Rank
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'chat'}
              className={`nav-tab ${activeTab === 'chat' ? 'active' : ''}`}
              onClick={() => setActiveTab('chat')}
            >
              <MessageSquare size={16} /> Fan Chat
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'ask'}
              className={`nav-tab ${activeTab === 'ask' ? 'active' : ''}`}
              onClick={() => setActiveTab('ask')}
            >
              <Sparkles size={16} /> Ask the Match
            </button>
          </nav>

          <main className="dashboard-grid">
            <div>
              {activeTab === 'commentary' && (
                <CommentaryFeed balls={balls} lastSeq={match?.lastSeq} wsStatus={wsStatus} />
              )}

              {activeTab === 'predict' && (
                <PredictionsPanel
                  match={match}
                  user={user}
                  selectedBucket={selectedBucket}
                  onSelectBucket={setSelectedBucket}
                  onSubmit={handlePredict}
                  myPredictions={myPredictions}
                  feedback={predFeedback}
                  submitting={predSubmitting}
                />
              )}

              {activeTab === 'chat' && (
                <FanChat
                  messages={chatMessages}
                  user={user}
                  chatText={chatText}
                  onChangeText={setChatText}
                  onSend={handleChatSend}
                  sending={chatSending}
                  error={chatError}
                  remainingQuota={remainingChatQuota}
                  wsStatus={wsStatus}
                />
              )}

              {activeTab === 'ask' && (
                <AskMatchPanel
                  question={askQuestion}
                  onChangeQuestion={setAskQuestion}
                  onSubmit={handleAskSubmit}
                  onVoiceAsk={handleVoiceAsk}
                  listening={listening}
                  loading={askLoading}
                  answer={askAnswer}
                  error={askError}
                />
              )}
            </div>

            <Sidebar leaderboard={leaderboard} stats={stats} />
          </main>

          <BottomNav activeTab={activeTab} onChange={setActiveTab} />
        </>
      )}

      <AuthModal
        open={authModal}
        mode={authMode}
        form={authForm}
        error={authError}
        busy={authBusy}
        googleClientId={googleClientId}
        onGoogleCredential={handleGoogleCredential}
        onChangeMode={(m) => {
          setAuthError('');
          setAuthMode(m);
        }}
        onChangeForm={setAuthForm}
        onSubmit={handleAuthSubmit}
        onClose={() => setAuthModal(false)}
      />
    </div>
  );
}
