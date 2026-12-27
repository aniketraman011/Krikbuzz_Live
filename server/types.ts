export type UserRole = 'fan' | 'admin';
export type Bucket = '0-5' | '6-10' | '11+';
export type ExtraType = 'wide' | 'noball' | 'bye' | 'legbye' | null;

export interface UserDoc {
  id: string;
  email: string;
  passwordHash: string;
  name: string;
  role: UserRole;
  avatar?: string | null;
  googleId?: string | null;
  provider?: string;
  createdAt: number;
}

export interface SafeUser {
  id: string;
  email: string;
  name: string;
  role: UserRole;
  avatar: string | null;
  provider: string;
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

export interface MatchDoc {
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
  updatedAt: number;
  lastTickAt?: number;
}

export interface BallDoc {
  id?: number;
  matchId: string;
  cycle: number;
  seq: number;
  innings: number;
  over: number;
  ballInOver: number;
  legalBall: boolean;
  batsman: string;
  nonStriker: string;
  bowler: string;
  runs: number;
  batRuns: number;
  extraRuns: number;
  extraType: ExtraType;
  isWicket: boolean;
  wicketType: string | null;
  dismissedPlayer: string | null;
  totalRuns: number;
  totalWickets: number;
  totalLegalBalls: number;
  commentary: string | null;
  createdAt: number;
}

export interface FormattedBall extends BallDoc {
  type: 'ball';
  overDisplay: string;
  overs: string;
  runRate: number;
}

export interface PredictionDoc {
  id: number;
  userId?: string;
  matchId?: string;
  cycle?: number;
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

export interface ChatMessageDoc {
  id: number;
  matchId: string;
  userId: string;
  userName: string;
  userRole: UserRole;
  text: string;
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

export interface MatchState extends MatchDoc {
  runs: number;
  wickets: number;
  legalBalls: number;
  overs: string;
  runRate: number;
  startedOver: number;
  nextPredictableOver: number;
  innings1Score: InningsTotals;
  lastSeq: number;
  latestBall: FormattedBall | null;
  recentBalls: FormattedBall[];
  summaries: InningsSummary[];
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
  matchTitle: string;
  teamA: string;
  teamB: string;
  currentInnings: number;
  battingTeam: string;
  bowlingTeam: string;
  score: string;
  runs: number;
  wickets: number;
  overs: string;
  runRate: number;
  target: number | null;
  totalBallsRecorded: number;
  totalFours: number;
  totalSixes: number;
  extras: {
    wide: number;
    noball: number;
    bye: number;
    legbye: number;
    total: number;
  };
  topScorers: BatterStat[];
  topBowlers: BowlerStat[];
  overRuns: Record<string, number>;
}

export interface Store {
  mode: 'mongodb' | 'sqlite';
  dbName?: string;
  close(): Promise<void>;
  findUserByEmail(email: string): Promise<UserDoc | null>;
  findUserById(id: string): Promise<UserDoc | null>;
  listUsers(): Promise<SafeUser[]>;
  createUser(userDoc: UserDoc): Promise<UserDoc>;
  updateUser(id: string, patch: Partial<Pick<UserDoc, 'name' | 'role' | 'avatar' | 'googleId' | 'provider'>>): Promise<UserDoc | null>;
  deleteUser(id: string): Promise<boolean>;
  countEntities(): Promise<AdminCounts>;
  getMatch(matchId: string): Promise<MatchDoc | null>;
  listMatchIds(): Promise<string[]>;
  createMatch(matchDoc: MatchDoc): Promise<MatchDoc>;
  updateMatch(matchId: string, patch: Partial<MatchDoc>): Promise<void>;
  tryAcquireMatchTickLock(matchId: string, now: number, minIntervalMs: number): Promise<boolean>;
  deleteMatch(matchId: string): Promise<boolean>;
  getMaxSeq(matchId: string): Promise<number>;
  nextSeq(matchId: string): Promise<number>;
  insertBall(ballDoc: BallDoc): Promise<BallDoc>;
  updateBall(matchId: string, seq: number, patch: Partial<Pick<BallDoc, 'commentary' | 'runs' | 'batRuns' | 'extraRuns' | 'isWicket'>>): Promise<BallDoc | null>;
  deleteBall(matchId: string, seq: number): Promise<boolean>;
  getBallsSince(matchId: string, since: number): Promise<BallDoc[]>;
  getRecentBalls(matchId: string, cycle: number, innings: number, limit?: number): Promise<BallDoc[]>;
  getInningsBalls(matchId: string, cycle: number, innings: number): Promise<BallDoc[]>;
  getCycleBalls(matchId: string, cycle: number, inningsOverride?: number | null): Promise<BallDoc[]>;
  hasBallInOrAfterOver(matchId: string, cycle: number, innings: number, over: number): Promise<boolean>;
  getOverRuns(matchId: string, cycle: number, innings: number, over: number): Promise<number>;
  updateBallCommentary(matchId: string, seq: number, commentary: string): Promise<void>;
  createPrediction(predDoc: {
    userId: string;
    matchId: string;
    cycle: number;
    innings: number;
    over: number;
    bucket: Bucket;
    createdAt: number;
  }): Promise<PredictionDoc>;
  getUserPredictions(userId: string, matchId: string, cycle: number): Promise<PredictionDoc[]>;
  getPendingPredictionsForOver(
    matchId: string,
    cycle: number,
    innings: number,
    over: number
  ): Promise<Array<{ id: number; userId: string; bucket: Bucket }>>;
  scorePrediction(id: number, points: number): Promise<void>;
  clearPredictions(matchId: string, userId?: string): Promise<number>;
  getLeaderboard(matchId: string): Promise<LeaderboardEntry[]>;
  getRecentChatMessages(matchId: string, limit?: number): Promise<ChatMessageDoc[]>;
  createChatMessage(msgDoc: Omit<ChatMessageDoc, 'id'>): Promise<ChatMessageDoc>;
  deleteChatMessage(id: number): Promise<boolean>;
  upsertInningsSummary(input: {
    matchId: string;
    cycle: number;
    innings: number;
    summary: Omit<InningsSummary, 'innings'>;
    createdAt: number;
  }): Promise<void>;
  getInningsSummaries(matchId: string, cycle: number): Promise<InningsSummary[]>;
}

export interface PubSubEvent {
  matchId: string;
  payload: Record<string, unknown>;
  originInstanceId?: string;
  eventId?: string;
}

export interface PubSub {
  mode: 'redis' | 'memory';
  instanceId: string;
  getStatus(): 'connected' | 'connecting' | 'disabled';
  publish(event: PubSubEvent): void;
  subscribe(handler: (event: PubSubEvent) => void): () => void;
  acquireLock(key: string, ttlMs: number): Promise<boolean | null>;
  isRateLimited(key: string, max: number, windowMs: number): Promise<boolean | null>;
  recordRateHit(key: string, windowMs: number): Promise<void>;
  close(): Promise<void>;
}
