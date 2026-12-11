import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { io as ioc } from 'socket.io-client';
import { createAppServer } from '../index.js';
import {
  ProfileStore,
  createEmptyStats,
  getLevelInfo,
  mergeStats
} from '../profileStore.js';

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

  it('merges extended submission, solve time, and difficulty stats', () => {
    const empty = createEmptyStats();
    expect(empty.totalSubmissions).toBe(0);
    expect(empty.validSubmissions).toBe(0);
    expect(empty.totalSolveMs).toBe(0);
    expect(empty.difficultyStats).toEqual({
      all: { solved: 0, attempts: 0 },
      easy: { solved: 0, attempts: 0 },
      medium: { solved: 0, attempts: 0 },
      hard: { solved: 0, attempts: 0 },
      expert: { solved: 0, attempts: 0 }
    });

    const merged = mergeStats(
      {
        ...empty,
        totalSubmissions: 10,
        validSubmissions: 7,
        totalSolveMs: 45000,
        difficultyStats: {
          all: { solved: 7, attempts: 10 },
          easy: { solved: 4, attempts: 5 },
          hard: { solved: 1, attempts: 2 }
        }
      },
      {
        totalSubmissions: 12,
        validSubmissions: 6,
        totalSolveMs: 52000,
        difficultyStats: {
          all: { solved: 6, attempts: 12 },
          easy: { solved: 3, attempts: 6 },
          expert: { solved: 2, attempts: 3 }
        }
      }
    );

    expect(merged.totalSubmissions).toBe(12);
    expect(merged.validSubmissions).toBe(7);
    expect(merged.totalSolveMs).toBe(52000);
    expect(merged.difficultyStats).toEqual({
      all: { solved: 7, attempts: 12 },
      easy: { solved: 4, attempts: 6 },
      medium: { solved: 0, attempts: 0 },
      hard: { solved: 1, attempts: 2 },
      expert: { solved: 2, attempts: 3 }
    });
  });

  it('returns global leaderboard sorted by XP descending with winRate and level info', () => {
    const dataFile = path.join(
      os.tmpdir(),
      `24-rush-global-${Date.now()}-${Math.random()}.json`
    );
    const store = new ProfileStore({
      dataFile,
      sessionSecret: 'test-secret',
      googleClientId: ''
    });

    store.upsertGoogleUser(
      { sub: 'u1', name: 'Bob', email: 'bob@example.com', picture: 'p1' },
      { xp: 150, roundsSolved: 5, matchesPlayed: 4, matchesWon: 1, bestSolveMs: 9000 }
    );
    store.upsertGoogleUser(
      { sub: 'u2', name: 'Carol', email: 'carol@example.com', picture: 'p2' },
      { xp: 320, roundsSolved: 12, matchesPlayed: 5, matchesWon: 4, bestSolveMs: 5200 }
    );
    store.upsertGoogleUser(
      { sub: 'u3', name: 'Dave', email: 'dave@example.com', picture: '' },
      { xp: 50, roundsSolved: 1, matchesPlayed: 0, matchesWon: 0, bestSolveMs: null }
    );

    const top2 = store.getGlobalLeaderboard(2);
    expect(top2).toHaveLength(2);
    expect(top2[0]).toEqual({
      name: 'Carol',
      picture: 'p2',
      xp: 320,
      level: 4,
      title: 'Fraction Wizard',
      roundsSolved: 12,
      matchesPlayed: 5,
      matchesWon: 4,
      bestSolveMs: 5200,
      winRate: 80
    });
    expect(top2[1]).toEqual({
      name: 'Bob',
      picture: 'p1',
      xp: 150,
      level: 2,
      title: 'Card Counter',
      roundsSolved: 5,
      matchesPlayed: 4,
      matchesWon: 1,
      bestSolveMs: 9000,
      winRate: 25
    });
    expect(store.getGlobalLeaderboard(10)[2].winRate).toBe(0);
  });

  it('records daily solves keeping best solveTimeMs per playerKey and persists daily leaderboard', () => {
    const stamp = `${Date.now()}-${Math.random()}`;
    const dataFile = path.join(os.tmpdir(), `24-rush-daily-profiles-${stamp}.json`);
    const dailyFile = path.join(os.tmpdir(), `24-rush-daily-board-${stamp}.json`);
    const store = new ProfileStore({
      dataFile,
      dailyFile,
      sessionSecret: 'test-secret',
      googleClientId: ''
    });

    store.recordDailySolve({
      dateStr: '2026-12-10',
      playerKey: 'p1',
      nickname: 'Alice',
      picture: 'a.png',
      solveTimeMs: 12500,
      expression: '(8 / 2) * 6'
    });
    // Slower solve for same player should not overwrite best time
    store.recordDailySolve({
      dateStr: '2026-12-10',
      playerKey: 'p1',
      nickname: 'Alice',
      picture: 'a.png',
      solveTimeMs: 18000,
      expression: '6 * 4'
    });
    // Faster solve for same player should update best time
    store.recordDailySolve({
      dateStr: '2026-12-10',
      playerKey: 'p1',
      nickname: 'Alice',
      picture: 'a.png',
      solveTimeMs: 7400,
      expression: '(3 * 8)'
    });
    store.recordDailySolve({
      dateStr: '2026-12-10',
      playerKey: 'p2',
      nickname: 'Bob',
      picture: '',
      solveTimeMs: 9100,
      expression: '4 * 6'
    });
    store.recordDailySolve({
      dateStr: '2026-12-11',
      playerKey: 'p2',
      nickname: 'Bob',
      picture: '',
      solveTimeMs: 5000,
      expression: '3 * 8'
    });

    const board = store.getDailyLeaderboard('2026-12-10');
    expect(board).toHaveLength(2);
    expect(board[0].playerKey).toBe('p1');
    expect(board[0].solveTimeMs).toBe(7400);
    expect(board[0].expression).toBe('(3 * 8)');
    expect(board[1].playerKey).toBe('p2');
    expect(board[1].solveTimeMs).toBe(9100);
    expect(store.getDailyLeaderboard('2026-12-09')).toEqual([]);

    const reloaded = new ProfileStore({
      dataFile,
      dailyFile,
      sessionSecret: 'test-secret',
      googleClientId: ''
    });
    const reloadedBoard = reloaded.getDailyLeaderboard('2026-12-10', 1);
    expect(reloadedBoard).toHaveLength(1);
    expect(reloadedBoard[0].nickname).toBe('Alice');
    expect(reloadedBoard[0].solveTimeMs).toBe(7400);
  });

  it('manages friend codes, requests, accept/remove, and live room invites', async () => {
    const stamp = `${Date.now()}-${Math.random()}`;
    const store = new ProfileStore({
      dataFile: path.join(os.tmpdir(), `24-rush-friends-${stamp}.json`),
      dailyFile: path.join(os.tmpdir(), `24-rush-friends-daily-${stamp}.json`),
      sessionSecret: 'test-secret',
      googleClientId: ''
    });

    const alice = store.upsertGoogleUser({
      sub: 'sub-alice',
      name: 'Alice',
      email: 'alice@example.com',
      picture: ''
    });
    const bob = store.upsertGoogleUser({
      sub: 'sub-bob',
      name: 'Bob',
      email: 'bob@example.com',
      picture: ''
    });
    expect(alice.friendCode).toHaveLength(6);
    expect(bob.friendCode).toHaveLength(6);

    const appServer = createAppServer({ profileStore: store });
    await new Promise((resolve) => appServer.server.listen(0, '127.0.0.1', resolve));
    const { port } = appServer.server.address();
    const baseUrl = `http://127.0.0.1:${port}`;

    const aliceCookie = `24rush_session=${encodeURIComponent(store.signSessionToken('sub-alice'))}`;
    const bobCookie = `24rush_session=${encodeURIComponent(store.signSessionToken('sub-bob'))}`;

    const aliceSocket = ioc(baseUrl, {
      transports: ['websocket'],
      extraHeaders: { cookie: aliceCookie }
    });
    const bobSocket = ioc(baseUrl, {
      transports: ['websocket'],
      extraHeaders: { cookie: bobCookie }
    });

    try {
      await Promise.all([
        new Promise((r) => aliceSocket.on('connect', r)),
        new Promise((r) => bobSocket.on('connect', r))
      ]);

      // Alice sends friend request using Bob's friend code
      const reqRes = await fetch(`${baseUrl}/api/friends/request`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          cookie: aliceCookie
        },
        body: JSON.stringify({ query: bob.friendCode })
      });
      const reqJson = await reqRes.json();
      expect(reqJson.ok).toBe(true);

      // Bob accepts
      const accRes = await fetch(`${baseUrl}/api/friends/respond`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          cookie: bobCookie
        },
        body: JSON.stringify({ fromSub: 'sub-alice', accept: true })
      });
      const accJson = await accRes.json();
      expect(accJson.ok).toBe(true);
      expect(accJson.friends.map((f) => f.sub)).toContain('sub-alice');

      // Alice creates a room -> Bob sees Alice's activeRoom in friends_state
      const presencePromise = new Promise((resolve) => {
        bobSocket.on('friends_state', (state) => {
          const a = state.friends?.find((f) => f.sub === 'sub-alice');
          if (a?.online && a?.activeRoom?.roomCode) {
            resolve(a);
          }
        });
      });

      const created = await new Promise((resolve) => {
        aliceSocket.emit('create_room', { nickname: 'Alice' }, resolve);
      });
      expect(created.ok).toBe(true);

      const alicePresence = await presencePromise;
      expect(alicePresence.activeRoom.roomCode).toBe(created.roomCode);

      // Alice invites Bob -> Bob receives room_invite
      const invitePromise = new Promise((resolve) => {
        bobSocket.once('room_invite', resolve);
      });
      const invAck = await new Promise((resolve) => {
        aliceSocket.emit(
          'invite_friend',
          { toSub: 'sub-bob', roomCode: created.roomCode },
          resolve
        );
      });
      expect(invAck.ok).toBe(true);
      const receivedInvite = await invitePromise;
      expect(receivedInvite.roomCode).toBe(created.roomCode);
      expect(receivedInvite.fromName).toBe('Alice');

      // Remove friend
      const delRes = await fetch(`${baseUrl}/api/friends/sub-bob`, {
        method: 'DELETE',
        headers: { cookie: aliceCookie }
      });
      const delJson = await delRes.json();
      expect(delJson.friends).toHaveLength(0);

      // Verify Bearer token works cross-origin without cookies and re-hydrates if needed
      const bearerToken = store.signSessionToken({
        sub: 'sub-charlie',
        name: 'Charlie',
        email: 'charlie@example.com',
        picture: ''
      });
      const meRes = await fetch(`${baseUrl}/api/auth/me`, {
        headers: { Authorization: `Bearer ${bearerToken}` }
      });
      const meJson = await meRes.json();
      expect(meJson.ok).toBe(true);
      expect(meJson.user?.name).toBe('Charlie');
    } finally {
      aliceSocket.disconnect();
      bobSocket.disconnect();
      await appServer.close();
    }
  });
});
