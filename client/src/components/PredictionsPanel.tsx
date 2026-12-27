import React from 'react';
import { CheckCircle2, Clock, Lock } from 'lucide-react';
import type { Bucket, MatchState, Prediction, User } from '../types';

const BUCKETS: Array<{ id: Bucket; label: string; desc: string }> = [
  { id: '0-5', label: '0–5 runs', desc: 'Tight / defensive over' },
  { id: '6-10', label: '6–10 runs', desc: 'Balanced scoring over' },
  { id: '11+', label: '11+ runs', desc: 'Big boundary over' },
];

interface PredictionsPanelProps {
  match: MatchState | null;
  user: User | null;
  selectedBucket: Bucket;
  onSelectBucket: (bucket: Bucket) => void;
  onSubmit: (e: React.FormEvent) => void;
  myPredictions: Prediction[];
  feedback: { type: string; text: string };
  submitting: boolean;
}

export default function PredictionsPanel({
  match,
  user,
  selectedBucket,
  onSelectBucket,
  onSubmit,
  myPredictions,
  feedback,
  submitting,
}: PredictionsPanelProps) {
  const targetInnings = match?.currentInnings || 1;
  const targetOver = match?.nextPredictableOver || 1;
  const legalInCurrentOver = (match?.legalBalls || 0) % 6;
  const ballsLeftUntilLock = match && match.startedOver > 0 ? 6 - legalInCurrentOver : 0;

  const existingForNext = myPredictions.find(
    (p) => p.innings === targetInnings && p.over === targetOver
  );

  const isLocked = Boolean(existingForNext) || targetOver > (match?.oversLimit || 20);

  return (
    <section className="card" aria-label="Over Predictions">
      <div className="section-header">
        <div>
          <h2 className="card-heading">Predict Over {targetOver}</h2>
          <div className="meta-text">
            10 pts for exact bucket · 3 pts for adjacent bucket · 1 prediction per over
          </div>
        </div>
      </div>

      <div className="predict-bar">
        {existingForNext ? (
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, color: 'var(--green)' }}>
            <CheckCircle2 size={16} />
            Submitted <strong>{existingForNext.bucket}</strong> for Inn {targetInnings} · Over {targetOver}
          </span>
        ) : (
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, color: 'var(--gold)' }}>
            <Clock size={16} />
            {ballsLeftUntilLock > 0
              ? `Locks in ${ballsLeftUntilLock} legal ball${ballsLeftUntilLock === 1 ? '' : 's'}`
              : 'Open for Over 1'}
          </span>
        )}
        <span className="meta-text" style={{ fontVariantNumeric: 'tabular-nums' }}>
          Current Over: {match?.startedOver || 0} · Innings {targetInnings}
        </span>
      </div>

      <form onSubmit={onSubmit}>
        <div className="bucket-grid" role="radiogroup" aria-label="Runs bucket">
          {BUCKETS.map((b) => {
            const isSelected = (existingForNext?.bucket || selectedBucket) === b.id;
            return (
              <button
                key={b.id}
                type="button"
                disabled={isLocked}
                className={`bucket-card ${isSelected ? 'selected' : ''}`}
                onClick={() => onSelectBucket(b.id)}
              >
                <div className="bucket-title">{b.label}</div>
                <div className="bucket-sub">{b.desc}</div>
              </button>
            );
          })}
        </div>

        <button
          type="submit"
          className="btn btn-primary"
          disabled={isLocked || submitting}
          style={{ width: '100%', marginTop: 12 }}
        >
          {existingForNext ? (
            <>
              <Lock size={15} /> Locked for Over {targetOver}
            </>
          ) : submitting ? (
            'Submitting...'
          ) : user ? (
            `Lock Prediction for Over ${targetOver}`
          ) : (
            'Sign In to Predict'
          )}
        </button>
      </form>

      {feedback.text && (
        <div
          className={`alert ${feedback.type === 'error' ? 'alert-error' : 'alert-success'}`}
          role="status"
        >
          {feedback.text}
        </div>
      )}

      <h3 style={{ margin: '20px 0 8px', fontSize: 15, fontWeight: 700 }}>
        Your Prediction History
      </h3>
      {myPredictions.length === 0 ? (
        <div className="empty-state">
          {user ? 'No predictions submitted yet.' : 'Sign in to predict overs and earn points.'}
        </div>
      ) : (
        <table className="data-table">
          <thead>
            <tr>
              <th>Innings</th>
              <th>Over</th>
              <th>Pick</th>
              <th>Result</th>
            </tr>
          </thead>
          <tbody>
            {myPredictions.map((p) => (
              <tr key={p.id}>
                <td>Inn {p.innings}</td>
                <td>Over {p.over}</td>
                <td>
                  <strong>{p.bucket}</strong>
                </td>
                <td>
                  {p.scored ? (
                    <span style={{ color: (p.points || 0) > 0 ? 'var(--green)' : 'var(--text-muted)' }}>
                      {(p.points || 0) > 0 ? `+${p.points} pts` : '0 pts'}
                    </span>
                  ) : (
                    <span style={{ color: 'var(--gold)' }}>Pending</span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
