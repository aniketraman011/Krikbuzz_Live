import React from 'react';
import { Activity, MessageSquare, Sparkles, Trophy } from 'lucide-react';
import type { TabId } from '../types';

const ITEMS: Array<{ id: TabId; label: string; icon: React.ComponentType<{ size?: number }> }> = [
  { id: 'commentary', label: 'Commentary', icon: Activity },
  { id: 'predict', label: 'Predict & Rank', icon: Trophy },
  { id: 'chat', label: 'Fan Chat', icon: MessageSquare },
  { id: 'ask', label: 'Ask the Match', icon: Sparkles },
];

interface BottomNavProps {
  activeTab: TabId;
  onChange: (tab: TabId) => void;
}

export default function BottomNav({ activeTab, onChange }: BottomNavProps) {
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
