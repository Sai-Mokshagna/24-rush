import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ProfileStore, getLevelInfo, mergeStats } from '../profileStore.js';

describe('ProfileStore, levels, and session tokens', () => {
  it('computes levels and titles from XP', () => {
    expect(getLevelInfo(0)).toEqual({
      xp: 0,
      level: 1,
      title: 'Rookie',
      currentLevelXp: 0,
      nextLevelXp: 100
    });
    expect(getLevelInfo(245)).toEqual({
      xp: 245,
      level: 3,
      title: 'Sharp Mind',
      currentLevelXp: 45,
      nextLevelXp: 100
    });
  });

  it('merges guest and saved stats without losing achievements or fastest solve', () => {
    const merged = mergeStats(
      {
        xp: 120,
        roundsSolved: 4,
        matchesPlayed: 1,
        matchesWon: 1,
        bestSolveMs: 9200,
        unlockedAchievements: ['first_solve', 'quick_draw']
      },
      {
        xp: 80,
        roundsSolved: 5,
        matchesPlayed: 2,
        matchesWon: 1,
        bestSolveMs: 14000,
        unlockedAchievements: ['first_solve', 'fraction_master']
      }
    );

    expect(merged.xp).toBe(120);
    expect(merged.roundsSolved).toBe(5);
    expect(merged.matchesPlayed).toBe(2);
    expect(merged.bestSolveMs).toBe(9200);
    expect(merged.unlockedAchievements).toEqual([
      'first_solve',
      'quick_draw',
      'fraction_master'
    ]);
  });

  it('signs and verifies session tokens and persists Google user profiles', () => {
    const dataFile = path.join(
      os.tmpdir(),
      `24-rush-profiles-${Date.now()}.json`
    );
    const store = new ProfileStore({
      dataFile,
      sessionSecret: 'test-secret',
      googleClientId: ''
    });

    const token = store.signSessionToken('google-sub-123');
    expect(store.verifySessionToken(token)).toBe('google-sub-123');
    expect(store.verifySessionToken(`${token}tampered`)).toBeNull();

    const record = store.upsertGoogleUser(
      {
        sub: 'google-sub-123',
        name: 'Alice',
        email: 'alice@example.com',
        picture: ''
      },
      {
        xp: 50,
        roundsSolved: 2,
        matchesPlayed: 1,
        matchesWon: 1,
        bestSolveMs: 8000,
        unlockedAchievements: ['first_solve']
      }
    );
    expect(record.stats.xp).toBe(50);

    const reloaded = new ProfileStore({
      dataFile,
      sessionSecret: 'test-secret',
      googleClientId: ''
    });
    expect(reloaded.getProfile('google-sub-123')?.name).toBe('Alice');
  });
});
