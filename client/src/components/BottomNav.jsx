import React from 'react';
import { Activity, MessageSquare, Sparkles, Trophy } from 'lucide-react';

const ITEMS = [
  { id: 'commentary', label: 'Commentary', icon: Activity },
  { id: 'predict', label: 'Predict & Rank', icon: Trophy },
  { id: 'chat', label: 'Fan Chat', icon: MessageSquare },
  { id: 'ask', label: 'Ask the Match', icon: Sparkles },
];

export default function BottomNav({ activeTab, onChange }) {
  return (
    <nav className="bottom-nav" aria-label="Mobile navigation">
      {ITEMS.map((item) => {
        const Icon = item.icon;
        return (
          <button
            key={item.id}
            type="button"
            className={`bottom-nav-btn ${activeTab === item.id ? 'active' : ''}`}
            onClick={() => onChange(item.id)}
            aria-current={activeTab === item.id ? 'page' : undefined}
          >
            <Icon size={18} />
            <span>{item.label}</span>
          </button>
        );
      })}
    </nav>
  );
}
