import React, { useEffect, useRef } from 'react';
import { Send, ShieldCheck } from 'lucide-react';
import { getAvatarColor, getInitials } from '../utils/ballFormat';
import type { ChatMessage, User, WsStatus } from '../types';

interface FanChatProps {
  messages: ChatMessage[];
  user: User | null;
  chatText: string;
  onChangeText: (text: string) => void;
  onSend: (e: React.FormEvent) => void;
  sending: boolean;
  error: string;
  remainingQuota: number;
  wsStatus: WsStatus;
}

export default function FanChat({
  messages,
  user,
  chatText,
  onChangeText,
  onSend,
  sending,
  error,
  remainingQuota,
  wsStatus,
}: FanChatProps) {
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (listRef.current) {
      listRef.current.scrollTop = listRef.current.scrollHeight;
    }
  }, [messages.length]);

  return (
    <section className="card chat-wrap" aria-label="Live Fan Chat">
      <div className="section-header" style={{ marginBottom: 4 }}>
        <div>
          <h2 className="card-heading">Fan Chat</h2>
          <div className="meta-text" style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 2 }}>
            <ShieldCheck size={13} color="var(--green)" />
            AI Moderated · {remainingQuota}/5 msgs left (10s)
          </div>
        </div>
        <span className="live-pill">
          <span className={`live-dot ${wsStatus}`} />
          {wsStatus === 'live' ? 'Connected' : 'Reconnecting'}
        </span>
      </div>

      <div className="chat-list" ref={listRef}>
        {messages.length === 0 ? (
          <div className="empty-state">No chat messages yet. Start the discussion!</div>
        ) : (
          messages.map((m) => (
            <div key={m.id} className="chat-row">
              <div
                className="chat-avatar"
                style={{ background: getAvatarColor(m.userName) }}
                aria-hidden="true"
              >
                {getInitials(m.userName)}
              </div>
              <div className="chat-bubble">
                <div className="chat-head">
                  <span className="chat-author">{m.userName}</span>
                  <span>
                    {new Date(m.createdAt).toLocaleTimeString([], {
                      hour: '2-digit',
                      minute: '2-digit',
                    })}
                  </span>
                </div>
                <div style={{ fontSize: 14, lineHeight: 1.45 }}>{m.text}</div>
              </div>
            </div>
          ))
        )}
      </div>

      <div className="chat-composer">
        <form onSubmit={onSend} className="input-row">
          <label htmlFor="chat-input" className="sr-only">
            Chat message
          </label>
          <input
            id="chat-input"
            className="input"
            placeholder={user ? 'Join the match conversation...' : 'Sign in to join fan chat'}
            value={chatText}
            onChange={(e) => onChangeText(e.target.value)}
            maxLength={500}
          />
          <button
            type="submit"
            className="btn btn-primary"
            disabled={sending}
            aria-label="Send chat message"
          >
            <Send size={16} />
          </button>
        </form>

        {error && (
          <div className="alert alert-error" role="alert">
            {error}
          </div>
        )}
      </div>
    </section>
  );
}
