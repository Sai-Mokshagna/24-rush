import { afterEach, describe, expect, it } from 'vitest';
import { io as ioc } from 'socket.io-client';
import { createAppServer } from '../index.js';
import { evaluateSubmission } from '../game24.js';

function makeDeterministicHand() {
  return {
    cards: [
      { id: 'A-spades', rank: 'A', suit: 'spades', symbol: '♠', color: 'black', value: 1, isFaceCard: true },
      { id: '3-hearts', rank: '3', suit: 'hearts', symbol: '♥', color: 'red', value: 3, isFaceCard: false },
      { id: '4-clubs', rank: '4', suit: 'clubs', symbol: '♣', color: 'black', value: 4, isFaceCard: false },
      { id: '6-diamonds', rank: '6', suit: 'diamonds', symbol: '♦', color: 'red', value: 6, isFaceCard: false }
    ],
    sampleSolution: '6 / (1 - 3 / 4)'
  };
}

function emitAck(socket, event, payload = {}) {
  return new Promise((resolve) => {
    socket.emit(event, payload, resolve);
  });
}

function waitForState(socket, predicate, timeoutMs = 4000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off('room_state', onState);
      reject(new Error('Timed out waiting for matching room_state'));
    }, timeoutMs);

    function onState(state) {
      if (predicate(state)) {
        clearTimeout(timer);
        socket.off('room_state', onState);
        resolve(state);
      }
    }

    socket.on('room_state', onState);
  });
}

describe('24 Rush multiplayer server', () => {
  const cleanups = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop();
      await fn();
    }
  });

  async function setupServer(opts = {}) {
    const appServer = createAppServer({
      totalRounds: opts.totalRounds ?? 5,
      roundDurationMs: opts.roundDurationMs ?? 60_000,
      intermissionMs: opts.intermissionMs ?? 120,
      hostTransferGraceMs: opts.hostTransferGraceMs ?? 150,
      dealHand: opts.dealHand ?? makeDeterministicHand
    });
    await new Promise((resolve) => appServer.server.listen(0, '127.0.0.1', resolve));
    const { port } = appServer.server.address();
    const url = `http://127.0.0.1:${port}`;
    const sockets = [];

    const connectClient = async () => {
      const sock = ioc(url, { transports: ['websocket'] });
      await new Promise((resolve) => sock.on('connect', resolve));
      sockets.push(sock);
      return sock;
    };

    cleanups.push(async () => {
      for (const s of sockets) {
        s.disconnect();
      }
      await appServer.close();
    });

    return { url, appServer, connectClient };
  }

  it('handles room creation, 2-player start gate, private wrong feedback, simultaneous submissions, and match completion + rematch', async () => {
    const { connectClient } = await setupServer({ totalRounds: 5, intermissionMs: 80 });
    const host = await connectClient();
    const guest = await connectClient();

    const created = await emitAck(host, 'create_room', { nickname: 'Alice' });
    expect(created.ok).toBe(true);
    expect(created.roomCode).toHaveLength(5);

    // Cannot start with 1 player
    const earlyStart = await emitAck(host, 'start_game');
    expect(earlyStart.ok).toBe(false);

    // Guest joins
    const joined = await emitAck(guest, 'join_room', {
      roomCode: created.roomCode,
      nickname: 'Bob'
    });
    expect(joined.ok).toBe(true);
    expect(joined.state.players).toHaveLength(2);

    // Non-host cannot start
    const guestStart = await emitAck(guest, 'start_game');
    expect(guestStart.ok).toBe(false);

    // Host starts Round 1
    const started = await emitAck(host, 'start_game');
    expect(started.ok).toBe(true);
    expect(started.state.phase).toBe('playing');
    expect(started.state.roundNumber).toBe(1);

    // Wrong answer gives private error and keeps round active
    const wrongRes = await emitAck(guest, 'submit_answer', {
      expression: '1 + 3 + 4 + 6'
    });
    expect(wrongRes.ok).toBe(false);
    expect(wrongRes.error).toContain('14');

    // Simultaneous valid submissions: only ONE earns the point
    const [r1, r2] = await Promise.all([
      emitAck(host, 'submit_answer', { expression: '6 / (1 - 3 / 4)' }),
      emitAck(guest, 'submit_answer', { expression: '6 / (1 - 3 / 4)' })
    ]);
    const wins = [r1, r2].filter((r) => r.ok);
    const losses = [r1, r2].filter((r) => !r.ok);
    expect(wins).toHaveLength(1);
    expect(losses).toHaveLength(1);
    expect(losses[0].error.toLowerCase()).toContain('ended');

    // Play rounds 2..5
    for (let round = 2; round <= 5; round += 1) {
      await waitForState(
        host,
        (s) => s.phase === 'playing' && s.roundNumber === round
      );
      const submitter = round % 2 === 0 ? guest : host;
      const winRes = await emitAck(submitter, 'submit_answer', {
        expression: '6 / (1 - 3 / 4)'
      });
      expect(winRes.ok).toBe(true);
    }

    const matchOverState = await waitForState(
      host,
      (s) => s.phase === 'match_over'
    );
    expect(matchOverState.matchResult).toBeTruthy();
    const totalScore = matchOverState.players.reduce((s, p) => s + p.score, 0);
    expect(totalScore).toBe(5);

    // Non-host cannot play again
    const guestRematch = await emitAck(guest, 'play_again');
    expect(guestRematch.ok).toBe(false);

    // Host triggers Play Again -> fresh Round 1 with 0 scores
    const rematch = await emitAck(host, 'play_again');
    expect(rematch.ok).toBe(true);
    expect(rematch.state.phase).toBe('playing');
    expect(rematch.state.roundNumber).toBe(1);
    expect(rematch.state.players.every((p) => p.score === 0)).toBe(true);
  });

  it('reveals a valid solution on round timeout and advances automatically', async () => {
    const { connectClient } = await setupServer({
      totalRounds: 5,
      roundDurationMs: 180,
      intermissionMs: 100
    });
    const host = await connectClient();
    const guest = await connectClient();

    const created = await emitAck(host, 'create_room', { nickname: 'Alice' });
    await emitAck(guest, 'join_room', {
      roomCode: created.roomCode,
      nickname: 'Bob'
    });
    await emitAck(host, 'start_game');

    const timeoutState = await waitForState(
      guest,
      (s) => s.phase === 'round_over' && s.roundNumber === 1
    );
    expect(timeoutState.roundResult.outcome).toBe('timeout');
    expect(
      evaluateSubmission(
        timeoutState.roundResult.revealedSolution,
        timeoutState.currentRound.cards
      ).ok
    ).toBe(true);

    const nextRound = await waitForState(
      guest,
      (s) => s.phase === 'playing' && s.roundNumber === 2
    );
    expect(nextRound.roundNumber).toBe(2);
  });

  it('restores seat and score on refresh and transfers host when host leaves', async () => {
    const { connectClient } = await setupServer({
      hostTransferGraceMs: 120,
      intermissionMs: 80
    });
    const host = await connectClient();
    const guest = await connectClient();

    const created = await emitAck(host, 'create_room', { nickname: 'Alice' });
    const joined = await emitAck(guest, 'join_room', {
      roomCode: created.roomCode,
      nickname: 'Bob'
    });
    await emitAck(host, 'start_game');

    // Guest wins round 1 so guest has 1 point
    await emitAck(guest, 'submit_answer', { expression: '6 / (1 - 3 / 4)' });

    // Guest refreshes (disconnect + new socket rejoin_room with token)
    guest.disconnect();
    const guestReloaded = await connectClient();
    const rejoined = await emitAck(guestReloaded, 'rejoin_room', {
      roomCode: created.roomCode,
      playerToken: joined.playerToken
    });
    expect(rejoined.ok).toBe(true);
    expect(rejoined.playerId).toBe(joined.playerId);
    const bob = rejoined.state.players.find((p) => p.nickname === 'Bob');
    expect(bob.score).toBe(1);

    // Host disconnects without returning -> host transfers after grace period
    const transferPromise = waitForState(guestReloaded, (s) => {
      const b = s.players.find((p) => p.nickname === 'Bob');
      return Boolean(b?.isHost);
    });
    host.disconnect();
    const transferredState = await transferPromise;
    expect(transferredState.hostId).toBe(joined.playerId);
  });

  it('supports No Limit rooms (roundDurationMs: null) without timing out', async () => {
    const { connectClient } = await setupServer({
      roundDurationMs: 120,
      intermissionMs: 80
    });
    const host = await connectClient();
    const guest = await connectClient();

    const created = await emitAck(host, 'create_room', {
      nickname: 'Alice',
      roundDurationMs: null
    });
    expect(created.ok).toBe(true);
    expect(created.state.roundDurationMs).toBeNull();

    await emitAck(guest, 'join_room', {
      roomCode: created.roomCode,
      nickname: 'Bob'
    });
    const started = await emitAck(host, 'start_game');
    expect(started.ok).toBe(true);
    expect(started.state.currentRound.endsAt).toBeNull();

    // Wait longer than server default 120ms to confirm it does not time out
    await new Promise((resolve) => setTimeout(resolve, 180));
    const winRes = await emitAck(host, 'submit_answer', {
      expression: '6 / (1 - 3 / 4)'
    });
    expect(winRes.ok).toBe(true);
  });

  it('returns the remaining player to lobby if only 1 player is left after someone leaves', async () => {
    const { connectClient } = await setupServer({ intermissionMs: 80 });
    const host = await connectClient();
    const guest = await connectClient();

    const created = await emitAck(host, 'create_room', { nickname: 'Alice' });
    await emitAck(guest, 'join_room', {
      roomCode: created.roomCode,
      nickname: 'Bob'
    });
    await emitAck(host, 'start_game');

    const lobbyReturn = waitForState(
      host,
      (s) => s.phase === 'lobby' && s.players.length === 1
    );
    await emitAck(guest, 'leave_room');
    const state = await lobbyReturn;
    expect(state.phase).toBe('lobby');
    expect(state.players[0].nickname).toBe('Alice');
    expect(state.players[0].score).toBe(0);
  });
});
