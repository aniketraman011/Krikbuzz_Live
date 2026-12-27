import React from 'react';
import { Mic, MicOff, Sparkles } from 'lucide-react';

const SUGGESTIONS = [
  'Who is the top scorer?',
  'Who has taken the most wickets?',
  'What is the current run rate?',
  'How many extras have been scored?',
];

interface AskMatchPanelProps {
  question: string;
  onChangeQuestion: (q: string) => void;
  onSubmit: (e: React.FormEvent | null, overrideQuestion?: string) => void;
  onVoiceAsk: () => void;
  listening: boolean;
  loading: boolean;
  answer: string;
  error: string;
}

export default function AskMatchPanel({
  question,
  onChangeQuestion,
  onSubmit,
  onVoiceAsk,
  listening,
  loading,
  answer,
  error,
}: AskMatchPanelProps) {
  return (
    <section className="card" aria-label="Ask the Match AI">
      <div className="section-header">
        <div>
          <h2 className="card-heading">
            <Sparkles size={17} color="var(--red)" />
            Ask the Match · Broadcast AI
          </h2>
          <div className="meta-text" style={{ marginTop: 2 }}>
            Answers grounded strictly in recorded match data — zero fabricated stats
          </div>
        </div>
      </div>

      <form onSubmit={(e) => onSubmit(e)} className="input-row">
        <label htmlFor="ask-input" className="sr-only">
          Ask a question about the match
        </label>
        <input
          id="ask-input"
          className="input"
          placeholder="Ask about top scorer, wickets, run rate, extras..."
          value={question}
          onChange={(e) => onChangeQuestion(e.target.value)}
        />
        <button
          type="button"
          className="btn btn-icon"
          onClick={onVoiceAsk}
          aria-label={listening ? 'Stop voice input' : 'Ask with voice'}
          title="Voice Ask"
        >
          {listening ? <MicOff size={17} color="var(--red)" /> : <Mic size={17} />}
        </button>
        <button type="submit" className="btn btn-primary" disabled={loading}>
          {loading ? 'Checking...' : 'Ask'}
        </button>
      </form>

      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 12 }}>
        {SUGGESTIONS.map((sample) => (
          <button
            key={sample}
            type="button"
            className="btn"
            style={{ fontSize: 12, minHeight: 34, padding: '0 10px' }}
            onClick={() => {
              onChangeQuestion(sample);
              onSubmit(null, sample);
            }}
          >
            {sample}
          </button>
        ))}
      </div>

      {loading && (
        <div className="skeleton" style={{ height: 56, marginTop: 14 }} aria-label="Loading answer" />
      )}

      {!loading && error && (
        <div className="alert alert-error" style={{ marginTop: 14 }} role="alert">
          {error}
        </div>
      )}

      {!loading && !error && answer && (
        <div className="alert alert-success" style={{ marginTop: 14 }} role="status">
          {answer}
        </div>
      )}
    </section>
  );
}
