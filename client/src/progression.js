export const STATS_KEY = '24rush.stats.v1';

export const DIFFICULTY_KEYS = ['easy', 'medium', 'hard', 'expert'];

export const TABLE_THEMES = [
  { id: 'paper', label: 'Paper Studio', unlockLevel: 1 },
  { id: 'felt', label: 'Classic Felt', unlockLevel: 1 },
  { id: 'midnight', label: 'Midnight Slate', unlockLevel: 2 },
  { id: 'gold', label: 'Gold Casino', unlockLevel: 3 },
  { id: 'mono', label: 'Minimalist Mono', unlockLevel: 4 }
];

export function isThemeUnlocked(themeId, level = 1) {
  const theme = TABLE_THEMES.find((t) => t.id === themeId);
  if (!theme) return false;
  return Number(level) >= theme.unlockLevel;
}

export function createEmptyDifficultyStats() {
  return {
    easy: { solved: 0, attempts: 0 },
    medium: { solved: 0, attempts: 0 },
    hard: { solved: 0, attempts: 0 },
    expert: { solved: 0, attempts: 0 }
  };
}

export const DEFAULT_ACHIEVEMENTS = [
  { id: 'first_solve', title: 'First 24', description: 'Solve your first round', icon: '🎯' },
  { id: 'quick_draw', title: 'Quick Draw', description: 'Solve a round in under 15 seconds', icon: '⚡' },
  { id: 'fraction_master', title: 'Fraction Master', description: 'Solve a round using division (/)', icon: '➗' },
  { id: 'expert_solver', title: 'Expert Mind', description: 'Solve a round on Expert difficulty', icon: '🧠' },
  { id: 'hat_trick', title: 'Hat Trick', description: 'Solve 3+ rounds in a single match', icon: '🎩' },
  { id: 'champion', title: 'Match Champion', description: 'Win a 5-round match', icon: '🏆' },
  { id: 'marathoner', title: 'Table Regular', description: 'Complete 5 matches', icon: '🃏' },
  { id: 'level_5', title: '24 Legend', description: 'Reach Level 5', icon: '🌟' }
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
  return { xp: safeXp, level, title, currentLevelXp, nextLevelXp };
}

function mergeDifficultyStats(aDiff, bDiff) {
  const result = createEmptyDifficultyStats();
  for (const key of DIFFICULTY_KEYS) {
    result[key] = {
      solved: Math.max(aDiff?.[key]?.solved ?? 0, bDiff?.[key]?.solved ?? 0),
      attempts: Math.max(aDiff?.[key]?.attempts ?? 0, bDiff?.[key]?.attempts ?? 0)
    };
  }
  return result;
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
    difficultyStats: createEmptyDifficultyStats(),
    unlockedAchievements: []
  };
}

export function loadLocalStats() {
  try {
    const raw = window.localStorage.getItem(STATS_KEY);
    if (!raw) return createEmptyStats();
    const parsed = JSON.parse(raw);
    const empty = createEmptyStats();
    return {
      ...empty,
      ...parsed,
      difficultyStats: mergeDifficultyStats(empty.difficultyStats, parsed?.difficultyStats)
    };
  } catch {
    return createEmptyStats();
  }
}

export function saveLocalStats(stats) {
  try {
    window.localStorage.setItem(STATS_KEY, JSON.stringify(stats));
  } catch {
    // Ignore storage errors
  }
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
  return {
    xp: Math.max(a.xp ?? 0, b.xp ?? 0),
    roundsSolved: Math.max(a.roundsSolved ?? 0, b.roundsSolved ?? 0),
    matchesPlayed: Math.max(a.matchesPlayed ?? 0, b.matchesPlayed ?? 0),
    matchesWon: Math.max(a.matchesWon ?? 0, b.matchesWon ?? 0),
    bestSolveMs,
    totalSubmissions: Math.max(a.totalSubmissions ?? 0, b.totalSubmissions ?? 0),
    validSubmissions: Math.max(a.validSubmissions ?? 0, b.validSubmissions ?? 0),
    totalSolveMs: Math.max(a.totalSolveMs ?? 0, b.totalSolveMs ?? 0),
    difficultyStats: mergeDifficultyStats(a.difficultyStats, b.difficultyStats),
    unlockedAchievements: unlocked
  };
}

export function recordAttempt(stats, { difficulty, valid, solveTimeMs } = {}) {
  const base = stats ?? createEmptyStats();
  const nextDiffStats = mergeDifficultyStats(base.difficultyStats, null);
  const diffKey = DIFFICULTY_KEYS.includes(difficulty) ? difficulty : null;

  if (diffKey) {
    nextDiffStats[diffKey] = {
      solved: nextDiffStats[diffKey].solved + (valid ? 1 : 0),
      attempts: nextDiffStats[diffKey].attempts + 1
    };
  }

  return {
    ...base,
    totalSubmissions: (base.totalSubmissions ?? 0) + 1,
    validSubmissions: (base.validSubmissions ?? 0) + (valid ? 1 : 0),
    totalSolveMs:
      (base.totalSolveMs ?? 0) +
      (valid && typeof solveTimeMs === 'number' && solveTimeMs >= 0 ? solveTimeMs : 0),
    difficultyStats: nextDiffStats
  };
}

export function applyWrongAttempt(stats, { difficulty } = {}) {
  return recordAttempt(stats, { difficulty, valid: false });
}

const DIFFICULTY_XP = {
  all: 25,
  easy: 20,
  medium: 25,
  hard: 35,
  expert: 50
};

export function applyRoundWin(stats, { solveTimeMs, expression, difficulty, matchRoundWins }) {
  const recorded = recordAttempt(stats, { difficulty, valid: true, solveTimeMs });
  const next = {
    ...recorded,
    unlockedAchievements: [...(recorded.unlockedAchievements ?? [])]
  };
  const newlyUnlocked = [];

  const baseXp = DIFFICULTY_XP[difficulty] ?? 25;
  const speedBonus = typeof solveTimeMs === 'number' && solveTimeMs < 15_000 ? 15 : 0;

  next.roundsSolved += 1;
  next.xp += baseXp + speedBonus;

  if (typeof solveTimeMs === 'number') {
    next.bestSolveMs = next.bestSolveMs
      ? Math.min(next.bestSolveMs, solveTimeMs)
      : solveTimeMs;
  }

  const unlock = (id) => {
    if (!next.unlockedAchievements.includes(id)) {
      next.unlockedAchievements.push(id);
      newlyUnlocked.push(id);
      next.xp += 20;
    }
  };

  unlock('first_solve');
  if (typeof solveTimeMs === 'number' && solveTimeMs < 15_000) {
    unlock('quick_draw');
  }
  if (typeof expression === 'string' && expression.includes('/')) {
    unlock('fraction_master');
  }
  if (difficulty === 'expert') {
    unlock('expert_solver');
  }
  if (matchRoundWins >= 3) {
    unlock('hat_trick');
  }
  if (getLevelInfo(next.xp).level >= 5) {
    unlock('level_5');
  }

  return { nextStats: next, newlyUnlocked, xpGained: next.xp - stats.xp };
}

export function applyMatchComplete(stats, { didWin }) {
  const next = {
    ...stats,
    unlockedAchievements: [...(stats.unlockedAchievements ?? [])]
  };
  const newlyUnlocked = [];

  next.matchesPlayed += 1;
  if (didWin) {
    next.matchesWon += 1;
    next.xp += 50;
  } else {
    next.xp += 15;
  }

  const unlock = (id) => {
    if (!next.unlockedAchievements.includes(id)) {
      next.unlockedAchievements.push(id);
      newlyUnlocked.push(id);
      next.xp += 20;
    }
  };

  if (didWin) {
    unlock('champion');
  }
  if (next.matchesPlayed >= 5) {
    unlock('marathoner');
  }
  if (getLevelInfo(next.xp).level >= 5) {
    unlock('level_5');
  }

  return { nextStats: next, newlyUnlocked, xpGained: next.xp - stats.xp };
}
