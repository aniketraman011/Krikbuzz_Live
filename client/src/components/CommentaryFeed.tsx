import React, { useEffect, useRef, useState } from 'react';
import { Pause, Play, Sparkles } from 'lucide-react';
import { formatBallBadge, getBallPillClass } from '../utils/ballFormat';
import type { Ball, WsStatus } from '../types';

interface CommentaryFeedProps {
  balls: Ball[];
  lastSeq?: number;
  wsStatus: WsStatus;
}

export default function CommentaryFeed({ balls, lastSeq, wsStatus }: CommentaryFeedProps) {
  const [paused, setPaused] = useState(false);
  const [frozenBalls, setFrozenBalls] = useState<Ball[]>(balls);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!paused) {
      setFrozenBalls(balls);
      if (listRef.current) {
        listRef.current.scrollTop = 0;
      }
    }
  }, [balls, paused]);

  const displayed = paused ? frozenBalls : balls;
  const bufferedCount = paused
    ? Math.max(0, (balls[0]?.seq || 0) - (frozenBalls[0]?.seq || 0))
    : 0;

  return (
    <section className="card" aria-label="Ball-by-Ball AI Commentary">
      <div className="section-header">
        <div>
          <h2 className="card-heading">Ball-by-Ball Commentary</h2>
          <div className="meta-text">Broadcast feed · Seq #{lastSeq || 0}</div>
        </div>

        <button
          type="button"
          className="btn"
          onClick={() => setPaused((p) => !p)}
          aria-pressed={paused}
        >
          {paused ? <Play size={15} /> : <Pause size={15} />}
          <span>
            {paused
              ? `Resume${bufferedCount > 0 ? ` (${bufferedCount} new)` : ''}`
              : 'Pause Scroll'}
          </span>
        </button>
      </div>

      {wsStatus === 'reconnecting' && (
        <div className="alert alert-error" style={{ marginBottom: 12, marginTop: 0 }} role="status">
          Connection interrupted — reconnecting and catching up missed deliveries...
        </div>
      )}

      {displayed.length === 0 ? (
        <div className="empty-state">Waiting for live deliveries...</div>
      ) : (
        <div className="timeline" ref={listRef}>
          {displayed.map((b) => {
            const cardClass = b.isWicket
              ? 'delivery-card is-wicket'
              : b.batRuns === 6
                ? 'delivery-card is-six'
                : b.batRuns === 4
                  ? 'delivery-card is-four'
                  : 'delivery-card';

            return (
              <article key={b.seq} className={cardClass}>
                <div className="delivery-left">
                  <span className="delivery-over">{b.overDisplay}</span>
                  <span className={getBallPillClass(b)}>{formatBallBadge(b)}</span>
                </div>
                <div>
                  <span className="ai-badge">
                    <Sparkles size={11} /> AI Commentary
                  </span>
                  <div className="delivery-text">
                    {b.commentary ||
                      `${b.bowler} to ${b.batsman}: ${
                        b.isWicket ? `OUT (${b.wicketType})!` : `${b.runs} run(s).`
                      }`}
                  </div>
                  <div className="delivery-sub">
                    {b.bowler} to {b.batsman} · Score {b.totalRuns}/{b.totalWickets} ({b.overs} ov)
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
