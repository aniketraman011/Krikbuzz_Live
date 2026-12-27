import type { Ball } from '../types';

export function formatBallBadge(ball: Ball): string {
  if (ball.isWicket) return 'W';
  if (ball.extraType === 'wide') return `${ball.runs}WD`;
  if (ball.extraType === 'noball') return `${ball.runs}NB`;
  if (ball.runs === 0) return '•';
  return String(ball.runs);
}

export function getBallPillClass(ball: Ball, isLatest = false): string {
  const pop = isLatest ? ' latest-pop' : '';
  if (ball.isWicket) return `ball-chip wicket${pop}`;
  if (ball.extraType === 'wide' || ball.extraType === 'noball') return `ball-chip extra${pop}`;
  if (ball.batRuns === 6) return `ball-chip six${pop}`;
  if (ball.batRuns === 4) return `ball-chip four${pop}`;
  if (ball.runs === 0) return `ball-chip dot${pop}`;
  return `ball-chip${pop}`;
}

export function getAvatarColor(name = ''): string {
  const palette = ['#E63946', '#4DA3FF', '#E8B44F', '#27AE75', '#A1A1AA'];
  let hash = 0;
  for (let i = 0; i < name.length; i += 1) {
    hash = name.charCodeAt(i) + ((hash << 5) - hash);
  }
  return palette[Math.abs(hash) % palette.length];
}

export function getInitials(name = 'Fan'): string {
  const parts = name.trim().split(/\s+/);
  if (parts.length >= 2) return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
  return name.slice(0, 2).toUpperCase();
}
