export type UserRole = 'fan' | 'admin';
export type Bucket = '0-5' | '6-10' | '11+';
export type WsStatus = 'connecting' | 'live' | 'reconnecting';
export type TabId = 'commentary' | 'predict' | 'chat' | 'ask';

export interface User {
  id: string;
  email: string;
  name: string;
  role: UserRole;
  avatar?: string | null;
  provider?: string;
  createdAt?: number;
}

export interface AdminCounts {
  totalMatches: number;
  totalUsers: number;
  totalAdmins: number;
  totalFans: number;
  totalBalls: number;
  totalPredictions: number;
  totalChatMessages: number;
}

export interface Ball {
  type: 'ball';
  id?: number;
  matchId: string;
  cycle: number;
  seq: number;
  innings: number;
  over: number;
  ballInOver: number;
  overDisplay: string;
  legalBall: boolean;
  batsman: string;
  nonStriker: string;
  bowler: string;
  runs: number;
  batRuns: number;
  extraRuns: number;
  extraType: 'wide' | 'noball' | 'bye' | 'legbye' | null;
  isWicket: boolean;
  wicketType: string | null;
  dismissedPlayer: string | null;
  totalRuns: number;
  totalWickets: number;
  totalLegalBalls: number;
  overs: string;
  runRate: number;
  commentary: string | null;
  createdAt: number;
}

export interface InningsSummary {
  innings: number;
  headline: string;
  highlights: string[];
}

export interface InningsTotals {
  runs: number;
  wickets: number;
  legalBalls: number;
  overs: string;
  runRate: number;
  startedOver: number;
}

export interface MatchState {
  id: string;
  title: string;
  teamA: string;
  teamB: string;
  teamAShort: string;
  teamBShort: string;
  oversLimit: number;
  status: string;
  currentInnings: number;
  battingTeam: string;
  bowlingTeam: string;
  target: number | null;
  cycle: number;
  runs: number;
  wickets: number;
  legalBalls: number;
  overs: string;
  runRate: number;
  startedOver: number;
  nextPredictableOver: number;
  innings1Score?: InningsTotals;
  lastSeq: number;
  latestBall: Ball | null;
  recentBalls: Ball[];
  summaries?: InningsSummary[];
}

export interface BatterStat {
  name: string;
  innings: number;
  runs: number;
  balls: number;
  fours: number;
  sixes: number;
  out: boolean;
  strikeRate: number;
}

export interface BowlerStat {
  name: string;
  innings: number;
  runsConceded: number;
  legalBalls: number;
  wickets: number;
  overs: string;
  economy: number;
}

export interface MatchStats {
  totalFours: number;
  totalSixes: number;
  extras?: {
    wide: number;
    noball: number;
    bye: number;
    legbye: number;
    total: number;
  };
  topScorers: BatterStat[];
  topBowlers: BowlerStat[];
}

export interface Prediction {
  id: number;
  innings: number;
  over: number;
  bucket: Bucket;
  points: number | null;
  scored: boolean;
  createdAt: number;
}

export interface LeaderboardEntry {
  userId: string;
  name: string;
  points: number;
  totalPredictions: number;
  exactHits: number;
}

export interface ChatMessage {
  id: number;
  matchId: string;
  userId: string;
  userName: string;
  userRole: UserRole;
  text: string;
  createdAt: number;
}

export interface AuthFormState {
  name: string;
  email: string;
  password: string;
}
