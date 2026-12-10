import crypto from 'node:crypto';
import { DIFFICULTIES, dealSolvableHand, evaluateSubmission } from './game24.js';

const ROOM_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const DEFAULT_TOTAL_ROUNDS = 5;
export const DEFAULT_ROUND_DURATION_MS = 60_000;
export const DEFAULT_INTERMISSION_MS = 4_000;
export const DEFAULT_HOST_TRANSFER_GRACE_MS = 4_000;
export const MAX_PLAYERS = 8;
export const MIN_PLAYERS_TO_START = 2;

export class RoomManager {
  constructor(options = {}) {
    this.totalRounds = options.totalRounds ?? DEFAULT_TOTAL_ROUNDS;
    this.roundDurationMs = options.roundDurationMs ?? DEFAULT_ROUND_DURATION_MS;
    this.intermissionMs = options.intermissionMs ?? DEFAULT_INTERMISSION_MS;
    this.hostTransferGraceMs =
      options.hostTransferGraceMs ?? DEFAULT_HOST_TRANSFER_GRACE_MS;
    this.dealHand = options.dealHand ?? dealSolvableHand;
    this.onRoomUpdated = options.onRoomUpdated ?? (() => {});

    this.rooms = new Map();
  }

  generateRoomCode() {
    for (let i = 0; i < 100; i += 1) {
      let code = '';
      for (let c = 0; c < 5; c += 1) {
        const idx = crypto.randomInt(0, ROOM_CODE_ALPHABET.length);
        code += ROOM_CODE_ALPHABET[idx];
      }
      if (!this.rooms.has(code)) {
        return code;
      }
    }
    throw new Error('Could not generate unique room code');
  }

  normalizeRoomCode(code) {
    return typeof code === 'string' ? code.trim().toUpperCase() : '';
  }

  normalizeNickname(nickname) {
    return typeof nickname === 'string' ? nickname.trim().replace(/\s+/g, ' ') : '';
  }

  validateNickname(nickname) {
    const clean = this.normalizeNickname(nickname);
    if (!clean) {
      return { ok: false, error: 'Enter a nickname' };
    }
    if (clean.length > 20) {
      return { ok: false, error: 'Nickname must be 20 characters or fewer' };
    }
    return { ok: true, nickname: clean };
  }

  createRoom({
    nickname,
    socketId,
    roundDurationMs = undefined,
    difficulty = 'all'
  }) {
    const check = this.validateNickname(nickname);
    if (!check.ok) {
      return check;
    }

    let resolvedDuration = this.roundDurationMs;
    if (roundDurationMs === null || roundDurationMs === 0) {
      resolvedDuration = null;
    } else if (
      typeof roundDurationMs === 'number' &&
      Number.isFinite(roundDurationMs) &&
      roundDurationMs >= 5_000 &&
      roundDurationMs <= 600_000
    ) {
      resolvedDuration = Math.floor(roundDurationMs);
    }

    const resolvedDifficulty = DIFFICULTIES.includes(difficulty)
      ? difficulty
      : 'all';

    const code = this.generateRoomCode();
    const playerId = crypto.randomUUID();
    const token = crypto.randomUUID();
    const now = Date.now();

    const hostPlayer = {
      id: playerId,
      token,
      nickname: check.nickname,
      score: 0,
      connected: true,
      socketId,
      joinedAt: now
    };

    const room = {
      code,
      hostId: playerId,
      phase: 'lobby',
      roundNumber: 0,
      totalRounds: this.totalRounds,
      roundDurationMs: resolvedDuration,
      difficulty: resolvedDifficulty,
      players: [hostPlayer],
      currentRound: null,
      roundResult: null,
      matchResult: null,
      roundTimer: null,
      intermissionTimer: null,
      hostTransferTimer: null,
      createdAt: now
    };

    this.rooms.set(code, room);
    return {
      ok: true,
      roomCode: code,
      playerId,
      playerToken: token,
      state: this.serializeRoom(room)
    };
  }

  joinRoom({ roomCode, nickname, socketId }) {
    const code = this.normalizeRoomCode(roomCode);
    const room = this.rooms.get(code);
    if (!room) {
      return { ok: false, error: `Room "${code}" not found` };
    }

    const check = this.validateNickname(nickname);
    if (!check.ok) {
      return check;
    }

    if (room.players.length >= MAX_PLAYERS) {
      return { ok: false, error: `Room is full (max ${MAX_PLAYERS} players)` };
    }

    const lowerName = check.nickname.toLowerCase();
    if (room.players.some((p) => p.nickname.toLowerCase() === lowerName)) {
      return {
        ok: false,
        error: `Nickname "${check.nickname}" is already taken in this room`
      };
    }

    const playerId = crypto.randomUUID();
    const token = crypto.randomUUID();
    const player = {
      id: playerId,
      token,
      nickname: check.nickname,
      score: 0,
      connected: true,
      socketId,
      joinedAt: Date.now()
    };

    room.players.push(player);
    this.onRoomUpdated(room);

    return {
      ok: true,
      roomCode: code,
      playerId,
      playerToken: token,
      state: this.serializeRoom(room)
    };
  }

  rejoinRoom({ roomCode, playerToken, socketId }) {
    const code = this.normalizeRoomCode(roomCode);
    const room = this.rooms.get(code);
    if (!room) {
      return { ok: false, error: 'Room no longer exists' };
    }

    const player = room.players.find((p) => p.token === playerToken);
    if (!player) {
      return { ok: false, error: 'Player session not found in this room' };
    }

    player.connected = true;
    player.socketId = socketId;

    if (player.id === room.hostId && room.hostTransferTimer) {
      clearTimeout(room.hostTransferTimer);
      room.hostTransferTimer = null;
    }

    // If room somehow had no connected host (e.g. everyone disconnected briefly), ensure valid host
    if (!room.players.some((p) => p.id === room.hostId)) {
      room.hostId = player.id;
    }

    this.onRoomUpdated(room);

    return {
      ok: true,
      roomCode: code,
      playerId: player.id,
      playerToken: player.token,
      state: this.serializeRoom(room)
    };
  }

  startMatch({ roomCode, playerId }) {
    const room = this.rooms.get(this.normalizeRoomCode(roomCode));
    if (!room) {
      return { ok: false, error: 'Room not found' };
    }
    if (room.hostId !== playerId) {
      return { ok: false, error: 'Only the host can start the game' };
    }
    if (room.phase !== 'lobby') {
      return { ok: false, error: 'Game has already started' };
    }
    if (room.players.length < MIN_PLAYERS_TO_START) {
      return {
        ok: false,
        error: `Need at least ${MIN_PLAYERS_TO_START} players to start`
      };
    }

    for (const p of room.players) {
      p.score = 0;
    }
    room.roundNumber = 0;
    room.matchResult = null;
    room.roundResult = null;

    this.#startNextRound(room);
    return { ok: true, state: this.serializeRoom(room) };
  }

  playAgain({ roomCode, playerId }) {
    const room = this.rooms.get(this.normalizeRoomCode(roomCode));
    if (!room) {
      return { ok: false, error: 'Room not found' };
    }
    if (room.hostId !== playerId) {
      return { ok: false, error: 'Only the host can start Play Again' };
    }
    if (room.phase !== 'match_over') {
      return { ok: false, error: 'Match is still in progress' };
    }

    this.#clearTimers(room);

    // Drop disconnected players on rematch? Only drop if disconnected AND we want clean seats,
    // or keep connected players. Keeping connected players prevents ghost seats from blocking 2-player start.
    room.players = room.players.filter((p) => p.connected);
    if (!room.players.some((p) => p.id === room.hostId) && room.players.length > 0) {
      room.hostId = room.players[0].id;
    }

    for (const p of room.players) {
      p.score = 0;
    }
    room.roundNumber = 0;
    room.currentRound = null;
    room.roundResult = null;
    room.matchResult = null;

    if (room.players.length < MIN_PLAYERS_TO_START) {
      room.phase = 'lobby';
      this.onRoomUpdated(room);
      return { ok: true, state: this.serializeRoom(room) };
    }

    this.#startNextRound(room);
    return { ok: true, state: this.serializeRoom(room) };
  }

  submitAnswer({ roomCode, playerId, expression, usedCardIds = null }) {
    const room = this.rooms.get(this.normalizeRoomCode(roomCode));
    if (!room) {
      return { ok: false, error: 'Room not found', code: 'ROOM_NOT_FOUND' };
    }
    const player = room.players.find((p) => p.id === playerId);
    if (!player) {
      return { ok: false, error: 'Player not in room', code: 'PLAYER_NOT_FOUND' };
    }
    if (room.phase !== 'playing' || !room.currentRound) {
      return {
        ok: false,
        error: 'This round has already ended',
        code: 'ROUND_ENDED'
      };
    }

    const check = evaluateSubmission(
      expression,
      room.currentRound.cards,
      usedCardIds
    );
    if (!check.ok) {
      return { ok: false, error: check.error, code: 'INVALID_ANSWER' };
    }

    // Valid answer received first! Immediately transition state synchronously.
    if (room.roundTimer) {
      clearTimeout(room.roundTimer);
      room.roundTimer = null;
    }

    const solvedAt = Date.now();
    player.score += 1;
    room.phase = 'round_over';
    room.roundResult = {
      outcome: 'won',
      winnerId: player.id,
      winnerNickname: player.nickname,
      winningExpression: expression.trim(),
      revealedSolution: room.currentRound.sampleSolution,
      solveTimeMs: Math.max(0, solvedAt - room.currentRound.startedAt),
      nextRoundAt: solvedAt + this.intermissionMs
    };

    this.onRoomUpdated(room);
    this.#scheduleAfterRound(room);

    return { ok: true, wonRound: true };
  }

  leaveRoom({ roomCode, playerId }) {
    const code = this.normalizeRoomCode(roomCode);
    const room = this.rooms.get(code);
    if (!room) {
      return { ok: false };
    }

    const idx = room.players.findIndex((p) => p.id === playerId);
    if (idx === -1) {
      return { ok: false };
    }

    const [removed] = room.players.splice(idx, 1);

    if (room.players.length === 0) {
      this.#destroyRoom(code);
      return { ok: true, roomDestroyed: true };
    }

    if (removed.id === room.hostId) {
      this.#transferHost(room);
    }

    if (room.players.length < MIN_PLAYERS_TO_START && room.phase !== 'lobby') {
      this.#clearTimers(room);
      room.phase = 'lobby';
      room.roundNumber = 0;
      room.currentRound = null;
      room.roundResult = null;
      room.matchResult = null;
      for (const p of room.players) {
        p.score = 0;
      }
    }

    this.onRoomUpdated(room);
    return { ok: true, roomDestroyed: false, state: this.serializeRoom(room) };
  }

  handleDisconnect(socketId) {
    for (const [code, room] of this.rooms.entries()) {
      const player = room.players.find((p) => p.socketId === socketId);
      if (!player) {
        continue;
      }

      player.connected = false;
      player.socketId = null;

      if (player.id === room.hostId) {
        const hasOtherConnected = room.players.some(
          (p) => p.id !== player.id && p.connected
        );
        if (hasOtherConnected && !room.hostTransferTimer) {
          room.hostTransferTimer = setTimeout(() => {
            room.hostTransferTimer = null;
            const currentHost = room.players.find((p) => p.id === room.hostId);
            if (!currentHost || !currentHost.connected) {
              this.#transferHost(room);
              this.onRoomUpdated(room);
            }
          }, this.hostTransferGraceMs);
        }
      }

      this.onRoomUpdated(room);
      return { roomCode: code, playerId: player.id };
    }
    return null;
  }

  getRoomInfo(roomCode) {
    const code = this.normalizeRoomCode(roomCode);
    const room = this.rooms.get(code);
    if (!room) {
      return null;
    }
    return {
      roomCode: room.code,
      phase: room.phase,
      playerCount: room.players.length,
      maxPlayers: MAX_PLAYERS
    };
  }

  getRoomState(roomCode) {
    const room = this.rooms.get(this.normalizeRoomCode(roomCode));
    return room ? this.serializeRoom(room) : null;
  }

  serializeRoom(room) {
    const now = Date.now();
    return {
      roomCode: room.code,
      hostId: room.hostId,
      phase: room.phase,
      roundNumber: room.roundNumber,
      totalRounds: room.totalRounds,
      roundDurationMs: room.roundDurationMs,
      difficulty: room.difficulty,
      minPlayersToStart: MIN_PLAYERS_TO_START,
      maxPlayers: MAX_PLAYERS,
      serverTime: now,
      players: room.players.map((p) => ({
        id: p.id,
        nickname: p.nickname,
        score: p.score,
        isHost: p.id === room.hostId,
        connected: p.connected
      })),
      currentRound: room.currentRound
        ? {
            roundNumber: room.currentRound.roundNumber,
            cards: room.currentRound.cards,
            startedAt: room.currentRound.startedAt,
            endsAt: room.currentRound.endsAt
          }
        : null,
      roundResult: room.roundResult,
      matchResult: room.matchResult
    };
  }

  dispose() {
    for (const code of this.rooms.keys()) {
      this.#destroyRoom(code);
    }
  }

  #transferHost(room) {
    if (room.hostTransferTimer) {
      clearTimeout(room.hostTransferTimer);
      room.hostTransferTimer = null;
    }
    const nextHost =
      room.players.find((p) => p.id !== room.hostId && p.connected) ??
      room.players.find((p) => p.id !== room.hostId);
    if (nextHost) {
      room.hostId = nextHost.id;
    }
  }

  #startNextRound(room) {
    if (room.roundTimer) {
      clearTimeout(room.roundTimer);
      room.roundTimer = null;
    }
    if (room.intermissionTimer) {
      clearTimeout(room.intermissionTimer);
      room.intermissionTimer = null;
    }

    room.roundNumber += 1;
    const { cards, sampleSolution } = this.dealHand({
      difficulty: room.difficulty
    });
    const now = Date.now();
    const hasLimit = typeof room.roundDurationMs === 'number' && room.roundDurationMs > 0;
    const endsAt = hasLimit ? now + room.roundDurationMs : null;

    room.phase = 'playing';
    room.roundResult = null;
    room.currentRound = {
      roundNumber: room.roundNumber,
      cards,
      sampleSolution,
      startedAt: now,
      endsAt
    };

    if (hasLimit) {
      room.roundTimer = setTimeout(() => {
        this.#handleTimeout(room.code, room.roundNumber);
      }, room.roundDurationMs);
    }

    this.onRoomUpdated(room);
  }

  #handleTimeout(roomCode, expectedRoundNumber) {
    const room = this.rooms.get(roomCode);
    if (
      !room ||
      room.phase !== 'playing' ||
      room.roundNumber !== expectedRoundNumber ||
      !room.currentRound
    ) {
      return;
    }

    room.roundTimer = null;
    room.phase = 'round_over';
    room.roundResult = {
      outcome: 'timeout',
      winnerId: null,
      winnerNickname: null,
      winningExpression: null,
      revealedSolution: room.currentRound.sampleSolution,
      nextRoundAt: Date.now() + this.intermissionMs
    };

    this.onRoomUpdated(room);
    this.#scheduleAfterRound(room);
  }

  #scheduleAfterRound(room) {
    if (room.intermissionTimer) {
      clearTimeout(room.intermissionTimer);
    }

    const roundNumberAtSchedule = room.roundNumber;
    room.intermissionTimer = setTimeout(() => {
      const current = this.rooms.get(room.code);
      if (
        !current ||
        current.phase !== 'round_over' ||
        current.roundNumber !== roundNumberAtSchedule
      ) {
        return;
      }
      current.intermissionTimer = null;

      if (current.roundNumber >= current.totalRounds) {
        this.#finishMatch(current);
      } else {
        this.#startNextRound(current);
      }
    }, this.intermissionMs);
  }

  #finishMatch(room) {
    room.phase = 'match_over';
    const standings = [...room.players]
      .map((p) => ({
        id: p.id,
        nickname: p.nickname,
        score: p.score,
        isHost: p.id === room.hostId,
        connected: p.connected
      }))
      .sort((a, b) => b.score - a.score || a.nickname.localeCompare(b.nickname));

    const topScore = standings[0]?.score ?? 0;
    const winners = standings.filter((p) => p.score === topScore);
    room.matchResult = {
      isTie: winners.length > 1,
      topScore,
      winners,
      standings
    };

    this.onRoomUpdated(room);
  }

  #clearTimers(room) {
    if (room.roundTimer) {
      clearTimeout(room.roundTimer);
      room.roundTimer = null;
    }
    if (room.intermissionTimer) {
      clearTimeout(room.intermissionTimer);
      room.intermissionTimer = null;
    }
    if (room.hostTransferTimer) {
      clearTimeout(room.hostTransferTimer);
      room.hostTransferTimer = null;
    }
  }

  #destroyRoom(code) {
    const room = this.rooms.get(code);
    if (!room) {
      return;
    }
    this.#clearTimers(room);
    this.rooms.delete(code);
  }
}
