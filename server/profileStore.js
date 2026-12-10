import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { OAuth2Client } from 'google-auth-library';

export const ACHIEVEMENTS = [
  {
    id: 'first_solve',
    title: 'First 24',
    description: 'Solve your first round',
    icon: '🎯'
  },
  {
    id: 'quick_draw',
    title: 'Quick Draw',
    description: 'Solve a round in under 15 seconds',
    icon: '⚡'
  },
  {
    id: 'fraction_master',
    title: 'Fraction Master',
    description: 'Solve a round using division (/)',
    icon: '➗'
  },
  {
    id: 'expert_solver',
    title: 'Expert Mind',
    description: 'Solve a round on Expert difficulty',
    icon: '🧠'
  },
  {
    id: 'hat_trick',
    title: 'Hat Trick',
    description: 'Solve 3+ rounds in a single match',
    icon: '🎩'
  },
  {
    id: 'champion',
    title: 'Match Champion',
    description: 'Win a 5-round match',
    icon: '🏆'
  },
  {
    id: 'marathoner',
    title: 'Table Regular',
    description: 'Complete 5 matches',
    icon: '🃏'
  },
  {
    id: 'level_5',
    title: '24 Legend',
    description: 'Reach Level 5',
    icon: '🌟'
  }
];

const LEVEL_TITLES = [
  'Rookie',
  'Card Counter',
  'Sharp Mind',
  'Fraction Wizard',
  '24 Master',
  '24 Grandmaster'
];

export function getLevelInfo(xp = 0) {
  const safeXp = Math.max(0, Math.floor(Number(xp) || 0));
  const level = Math.floor(safeXp / 100) + 1;
  const currentLevelXp = safeXp % 100;
  const nextLevelXp = 100;
  const title =
    LEVEL_TITLES[Math.min(level - 1, LEVEL_TITLES.length - 1)] ?? '24 Legend';
  return {
    xp: safeXp,
    level,
    title,
    currentLevelXp,
    nextLevelXp
  };
}

const DIFFICULTY_KEYS = ['all', 'easy', 'medium', 'hard', 'expert'];

function createDefaultDifficultyStats() {
  return {
    all: { solved: 0, attempts: 0 },
    easy: { solved: 0, attempts: 0 },
    medium: { solved: 0, attempts: 0 },
    hard: { solved: 0, attempts: 0 },
    expert: { solved: 0, attempts: 0 }
  };
}

export function createEmptyStats() {
  return {
    xp: 0,
    roundsSolved: 0,
    matchesPlayed: 0,
    matchesWon: 0,
    bestSolveMs: null,
    totalSubmissions: 0,
    validSubmissions: 0,
    totalSolveMs: 0,
    difficultyStats: createDefaultDifficultyStats(),
    unlockedAchievements: []
  };
}

export function mergeStats(base, incoming) {
  const a = base ?? createEmptyStats();
  const b = incoming ?? createEmptyStats();
  const unlocked = Array.from(
    new Set([...(a.unlockedAchievements ?? []), ...(b.unlockedAchievements ?? [])])
  );
  const bestSolveMs =
    a.bestSolveMs && b.bestSolveMs
      ? Math.min(a.bestSolveMs, b.bestSolveMs)
      : a.bestSolveMs ?? b.bestSolveMs ?? null;

  const difficultyStats = {};
  for (const key of DIFFICULTY_KEYS) {
    difficultyStats[key] = {
      solved: Math.max(
        a.difficultyStats?.[key]?.solved ?? 0,
        b.difficultyStats?.[key]?.solved ?? 0
      ),
      attempts: Math.max(
        a.difficultyStats?.[key]?.attempts ?? 0,
        b.difficultyStats?.[key]?.attempts ?? 0
      )
    };
  }

  return {
    xp: Math.max(a.xp ?? 0, b.xp ?? 0),
    roundsSolved: Math.max(a.roundsSolved ?? 0, b.roundsSolved ?? 0),
    matchesPlayed: Math.max(a.matchesPlayed ?? 0, b.matchesPlayed ?? 0),
    matchesWon: Math.max(a.matchesWon ?? 0, b.matchesWon ?? 0),
    bestSolveMs,
    totalSubmissions: Math.max(a.totalSubmissions ?? 0, b.totalSubmissions ?? 0),
    validSubmissions: Math.max(a.validSubmissions ?? 0, b.validSubmissions ?? 0),
    totalSolveMs: Math.max(a.totalSolveMs ?? 0, b.totalSolveMs ?? 0),
    difficultyStats,
    unlockedAchievements: unlocked
  };
}

export class ProfileStore {
  constructor(options = {}) {
    this.googleClientId =
      options.googleClientId ?? process.env.GOOGLE_CLIENT_ID ?? '';
    this.sessionSecret =
      options.sessionSecret ??
      process.env.SESSION_SECRET ??
      crypto.randomBytes(32).toString('hex');
    this.dataFile =
      options.dataFile ?? path.resolve(process.cwd(), 'data/profiles.json');
    this.dailyFile =
      options.dailyFile ??
      path.join(path.dirname(this.dataFile), 'daily-leaderboard.json');
    this.oauthClient = this.googleClientId
      ? new OAuth2Client(this.googleClientId)
      : null;
    this.profiles = new Map();
    this.dailyBoards = new Map();
    this.#load();
    this.#loadDaily();
  }

  isGoogleEnabled() {
    return Boolean(this.googleClientId && this.oauthClient);
  }

  async verifyGoogleCredential(credential) {
    if (!this.isGoogleEnabled()) {
      throw new Error('Google Sign-In is not configured on the server');
    }
    const ticket = await this.oauthClient.verifyIdToken({
      idToken: credential,
      audience: this.googleClientId
    });
    const payload = ticket.getPayload();
    if (!payload?.sub) {
      throw new Error('Invalid Google token payload');
    }
    return {
      sub: payload.sub,
      name: payload.name || payload.email?.split('@')[0] || 'Player',
      email: payload.email || '',
      picture: payload.picture || ''
    };
  }

  upsertGoogleUser(googleUser, guestStats = null) {
    const existing = this.profiles.get(googleUser.sub);
    const stats = mergeStats(existing?.stats, guestStats);
    const record = {
      sub: googleUser.sub,
      name: googleUser.name,
      email: googleUser.email,
      picture: googleUser.picture,
      stats,
      updatedAt: Date.now()
    };
    this.profiles.set(googleUser.sub, record);
    this.#save();
    return record;
  }

  getProfile(sub) {
    return this.profiles.get(sub) ?? null;
  }

  updateStats(sub, incomingStats) {
    const existing = this.profiles.get(sub);
    if (!existing) {
      return null;
    }
    existing.stats = mergeStats(existing.stats, incomingStats);
    existing.updatedAt = Date.now();
    this.#save();
    return existing;
  }

  recordDailySolve({
    dateStr,
    playerKey,
    nickname,
    picture = '',
    solveTimeMs,
    expression = ''
  }) {
    if (!dateStr || !playerKey) {
      return null;
    }
    const safeSolveMs = Math.max(0, Math.round(Number(solveTimeMs) || 0));
    let board = this.dailyBoards.get(dateStr);
    if (!board) {
      board = new Map();
      this.dailyBoards.set(dateStr, board);
    }

    const existing = board.get(playerKey);
    if (!existing || safeSolveMs < existing.solveTimeMs) {
      const entry = {
        playerKey,
        nickname: nickname || 'Player',
        picture: picture || '',
        solveTimeMs: safeSolveMs,
        expression: expression || '',
        solvedAt: Date.now()
      };
      board.set(playerKey, entry);
      this.#saveDaily();
      return entry;
    }

    return existing;
  }

  getDailyLeaderboard(dateStr, limit = 20) {
    const board = this.dailyBoards.get(dateStr);
    if (!board) {
      return [];
    }
    return [...board.values()]
      .sort((a, b) => a.solveTimeMs - b.solveTimeMs || a.solvedAt - b.solvedAt)
      .slice(0, limit);
  }

  getGlobalLeaderboard(limit = 20) {
    return [...this.profiles.values()]
      .map((profile) => {
        const stats = profile.stats ?? createEmptyStats();
        const levelInfo = getLevelInfo(stats.xp ?? 0);
        const matchesPlayed = stats.matchesPlayed ?? 0;
        const matchesWon = stats.matchesWon ?? 0;
        const winRate =
          matchesPlayed > 0 ? Math.round((matchesWon / matchesPlayed) * 100) : 0;

        return {
          name: profile.name || 'Player',
          picture: profile.picture || '',
          xp: levelInfo.xp,
          level: levelInfo.level,
          title: levelInfo.title,
          roundsSolved: stats.roundsSolved ?? 0,
          matchesPlayed,
          matchesWon,
          bestSolveMs: stats.bestSolveMs ?? null,
          winRate
        };
      })
      .sort((a, b) => b.xp - a.xp || b.roundsSolved - a.roundsSolved)
      .slice(0, limit);
  }

  signSessionToken(sub) {
    const payload = Buffer.from(
      JSON.stringify({ sub, iat: Date.now() }),
      'utf8'
    ).toString('base64url');
    const sig = crypto
      .createHmac('sha256', this.sessionSecret)
      .update(payload)
      .digest('base64url');
    return `${payload}.${sig}`;
  }

  verifySessionToken(token) {
    if (typeof token !== 'string' || !token.includes('.')) {
      return null;
    }
    const [payload, sig] = token.split('.');
    if (!payload || !sig) {
      return null;
    }
    const expected = crypto
      .createHmac('sha256', this.sessionSecret)
      .update(payload)
      .digest('base64url');
    const sigBuf = Buffer.from(sig);
    const expBuf = Buffer.from(expected);
    if (
      sigBuf.length !== expBuf.length ||
      !crypto.timingSafeEqual(sigBuf, expBuf)
    ) {
      return null;
    }
    try {
      const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
      return parsed?.sub ?? null;
    } catch {
      return null;
    }
  }

  #load() {
    try {
      if (!fs.existsSync(this.dataFile)) {
        return;
      }
      const raw = fs.readFileSync(this.dataFile, 'utf8');
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        for (const [sub, rec] of Object.entries(parsed)) {
          this.profiles.set(sub, rec);
        }
      }
    } catch {
      // Ignore corrupt or missing file on startup
    }
  }

  #save() {
    try {
      fs.mkdirSync(path.dirname(this.dataFile), { recursive: true });
      const obj = Object.fromEntries(this.profiles.entries());
      fs.writeFileSync(this.dataFile, JSON.stringify(obj, null, 2), 'utf8');
    } catch {
      // Ignore disk write errors in read-only environments
    }
  }

  #loadDaily() {
    try {
      if (!fs.existsSync(this.dailyFile)) {
        return;
      }
      const raw = fs.readFileSync(this.dailyFile, 'utf8');
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        for (const [dateStr, entries] of Object.entries(parsed)) {
          if (entries && typeof entries === 'object') {
            this.dailyBoards.set(dateStr, new Map(Object.entries(entries)));
          }
        }
      }
    } catch {
      // Ignore corrupt or missing file on startup
    }
  }

  #saveDaily() {
    try {
      fs.mkdirSync(path.dirname(this.dailyFile), { recursive: true });
      const obj = {};
      for (const [dateStr, board] of this.dailyBoards.entries()) {
        obj[dateStr] = Object.fromEntries(board.entries());
      }
      fs.writeFileSync(this.dailyFile, JSON.stringify(obj, null, 2), 'utf8');
    } catch {
      // Ignore disk write errors in read-only environments
    }
  }
}
