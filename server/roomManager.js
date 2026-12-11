import crypto from 'node:crypto';
import {
  DIFFICULTIES,
  RANDOM_TARGETS,
  dealSolvableHand,
  evaluateSubmission,
  findSolutions
} from './game24.js';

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
      const code = String(crypto.randomInt(1, 1000));
      if (!this.rooms.has(code)) {
        return code;
      }
    }
    for (let n = 1; n <= 999; n += 1) {
      const code = String(n);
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
    difficulty = 'all',
    targetMode = 'fixed',
    targetNumber = 24
  }) {
    const check = this.validateNickname(nickname);
    if (!check.ok) {
      return check;
    }

    const resolvedDuration = this.#resolveRoundDuration(
      roundDurationMs,
      this.roundDurationMs
    );
    const resolvedDifficulty = this.#resolveDifficulty(difficulty, 'all');
    const resolvedTargetMode = this.#resolveTargetMode(targetMode, 'fixed');
    const resolvedTargetNumber = this.#resolveTargetNumber(targetNumber, 24);

    const code = this.generateRoomCode();
    const playerId = crypto.randomUUID();
    const token = crypto.randomUUID();
    const now = Date.now();

    const hostPlayer = this.#createPlayer({
      id: playerId,
      token,
      nickname: check.nickname,
      socketId,
      joinedAt: now
    });

    const room = {
      code,
      hostId: playerId,
      phase: 'lobby',
      roundNumber: 0,
      totalRounds: this.totalRounds,
      roundDurationMs: resolvedDuration,
      difficulty: resolvedDifficulty,
      targetMode: resolvedTargetMode,
      targetNumber: resolvedTargetNumber,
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
    const player = this.#createPlayer({
      id: playerId,
      token,
      nickname: check.nickname,
      socketId,
      joinedAt: Date.now()
    });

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
      this.#resetPlayerStats(p);
    }
    room.roundNumber = 0;
    room.matchResult = null;
    room.roundResult = null;

    this.#startNextRound(room);
    return { ok: true, state: this.serializeRoom(room) };
  }

  updateSettings({
    roomCode,
    playerId,
    difficulty = undefined,
    roundDurationMs = undefined,
    targetMode = undefined,
    targetNumber = undefined
  }) {
    const room = this.rooms.get(this.normalizeRoomCode(roomCode));
    if (!room) {
      return { ok: false, error: 'Room not found' };
    }
    if (room.hostId !== playerId) {
      return { ok: false, error: 'Only the host can update settings' };
    }
    if (room.phase !== 'lobby' && room.phase !== 'match_over') {
      return {
        ok: false,
        error: 'Settings can only be updated in the lobby or after a match'
      };
    }

    this.#applySettings(room, {
      difficulty,
      roundDurationMs,
      targetMode,
      targetNumber
    });
    this.onRoomUpdated(room);
    return { ok: true, state: this.serializeRoom(room) };
  }

  playAgain({
    roomCode,
    playerId,
    difficulty = undefined,
    roundDurationMs = undefined,
    targetMode = undefined,
    targetNumber = undefined
  }) {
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

    this.#applySettings(room, {
      difficulty,
      roundDurationMs,
      targetMode,
      targetNumber
    });

    // Drop disconnected players on rematch? Only drop if disconnected AND we want clean seats,
    // or keep connected players. Keeping connected players prevents ghost seats from blocking 2-player start.
    room.players = room.players.filter((p) => p.connected);
    if (!room.players.some((p) => p.id === room.hostId) && room.players.length > 0) {
      room.hostId = room.players[0].id;
    }

    for (const p of room.players) {
      this.#resetPlayerStats(p);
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
      usedCardIds,
      room.currentRound.targetNumber
    );
    if (!check.ok) {
      player.wrongSubmissions += 1;
      return { ok: false, error: check.error, code: 'INVALID_ANSWER' };
    }

    // Valid answer received first! Immediately transition state synchronously.
    if (room.roundTimer) {
      clearTimeout(room.roundTimer);
      room.roundTimer = null;
    }

    const solvedAt = Date.now();
    const solveTimeMs = Math.max(0, solvedAt - room.currentRound.startedAt);
    player.score += 1;
    player.validSubmissions += 1;
    player.solveTimesMs.push(solveTimeMs);
    if (typeof expression === 'string' && expression.includes('/')) {
      player.fractionSolves += 1;
    }
    player.streak += 1;
    if (player.streak > player.bestStreak) {
      player.bestStreak = player.streak;
    }
    for (const p of room.players) {
      if (p.id !== player.id) {
        p.streak = 0;
      }
    }

    room.phase = 'round_over';
    room.roundResult = {
      outcome: 'won',
      reason: 'solved',
      winnerId: player.id,
      winnerNickname: player.nickname,
      winningExpression: expression.trim(),
      revealedSolution: room.currentRound.sampleSolution,
      alternateSolution: room.currentRound.alternateSolution,
      solutionCount: room.currentRound.solutionCount,
      targetNumber: room.currentRound.targetNumber,
      solveTimeMs,
      nextRoundAt: solvedAt + this.intermissionMs
    };

    this.onRoomUpdated(room);
    this.#scheduleAfterRound(room);

    return { ok: true, wonRound: true };
  }

  voteSkip({ roomCode, playerId }) {
    const room = this.rooms.get(this.normalizeRoomCode(roomCode));
    if (!room) {
      return { ok: false, error: 'Room not found' };
    }
    const player = room.players.find((p) => p.id === playerId);
    if (!player) {
      return { ok: false, error: 'Player not in room' };
    }
    if (room.phase !== 'playing' || !room.currentRound) {
      return { ok: false, error: 'Round is not active' };
    }

    const { skipVotes } = room.currentRound;
    if (skipVotes.has(playerId)) {
      skipVotes.delete(playerId);
    } else {
      skipVotes.add(playerId);
    }

    const connectedPlayersCount = Math.max(
      1,
      room.players.filter((p) => p.connected).length
    );

    if (skipVotes.size > connectedPlayersCount / 2) {
      if (room.roundTimer) {
        clearTimeout(room.roundTimer);
        room.roundTimer = null;
      }

      for (const p of room.players) {
        p.streak = 0;
      }

      room.phase = 'round_over';
      room.roundResult = {
        outcome: 'skipped',
        reason: 'skipped',
        winnerId: null,
        winnerNickname: null,
        winningExpression: null,
        revealedSolution: room.currentRound.sampleSolution,
        alternateSolution: room.currentRound.alternateSolution,
        solutionCount: room.currentRound.solutionCount,
        targetNumber: room.currentRound.targetNumber,
        nextRoundAt: Date.now() + this.intermissionMs
      };

      this.onRoomUpdated(room);
      this.#scheduleAfterRound(room);

      return {
        ok: true,
        skipped: true,
        skipVotesCount: skipVotes.size,
        state: this.serializeRoom(room)
      };
    }

    this.onRoomUpdated(room);
    return {
      ok: true,
      skipped: false,
      voted: skipVotes.has(playerId),
      skipVotesCount: skipVotes.size,
      state: this.serializeRoom(room)
    };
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
        this.#resetPlayerStats(p);
      }
    }

    this.onRoomUpdated(room);
    return { ok: true, roomDestroyed: false, state: this.serializeRoom(room) };
  }

  kickPlayer({ roomCode, hostId, targetPlayerId }) {
    const code = this.normalizeRoomCode(roomCode);
    const room = this.rooms.get(code);
    if (!room) {
      return { ok: false, error: 'Room not found' };
    }
    if (room.hostId !== hostId) {
      return { ok: false, error: 'Only the host can kick players' };
    }
    if (!targetPlayerId || targetPlayerId === hostId) {
      return { ok: false, error: 'Cannot kick yourself' };
    }

    const idx = room.players.findIndex((p) => p.id === targetPlayerId);
    if (idx === -1) {
      return { ok: false, error: 'Player not found in room' };
    }

    const [kicked] = room.players.splice(idx, 1);
    if (room.currentRound?.skipVotes) {
      room.currentRound.skipVotes.delete(kicked.id);
    }

    if (room.players.length < MIN_PLAYERS_TO_START && room.phase !== 'lobby') {
      this.#clearTimers(room);
      room.phase = 'lobby';
      room.roundNumber = 0;
      room.currentRound = null;
      room.roundResult = null;
      room.matchResult = null;
      for (const p of room.players) {
        this.#resetPlayerStats(p);
      }
    }

    this.onRoomUpdated(room);
    return {
      ok: true,
      kickedPlayer: {
        id: kicked.id,
        nickname: kicked.nickname,
        socketId: kicked.socketId
      },
      state: this.serializeRoom(room)
    };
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
    const connectedCount = Math.max(
      1,
      room.players.filter((p) => p.connected).length
    );
    const skipVotesCount = room.currentRound
      ? room.currentRound.skipVotes.size
      : 0;
    const skipVotesNeeded = Math.floor(connectedCount / 2) + 1;

    return {
      roomCode: room.code,
      hostId: room.hostId,
      phase: room.phase,
      roundNumber: room.roundNumber,
      totalRounds: room.totalRounds,
      roundDurationMs: room.roundDurationMs,
      difficulty: room.difficulty,
      targetMode: room.targetMode,
      targetNumber: room.targetNumber,
      minPlayersToStart: MIN_PLAYERS_TO_START,
      maxPlayers: MAX_PLAYERS,
      serverTime: now,
      players: room.players.map((p) => ({
        id: p.id,
        nickname: p.nickname,
        score: p.score,
        streak: p.streak,
        bestStreak: p.bestStreak,
        votedSkip: room.currentRound
          ? room.currentRound.skipVotes.has(p.id)
          : false,
        isHost: p.id === room.hostId,
        connected: p.connected
      })),
      currentRound: room.currentRound
        ? {
            roundNumber: room.currentRound.roundNumber,
            cards: room.currentRound.cards,
            targetNumber: room.currentRound.targetNumber,
            skipVotesCount,
            skipVotesNeeded,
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
    const roundTarget =
      room.targetMode === 'random'
        ? RANDOM_TARGETS[crypto.randomInt(0, RANDOM_TARGETS.length)]
        : room.targetNumber;
    const { cards, sampleSolution } = this.dealHand({
      difficulty: room.difficulty,
      target: roundTarget
    });
    const { solutions, totalFound } = findSolutions(cards, roundTarget, 5);
    const now = Date.now();
    const hasLimit = typeof room.roundDurationMs === 'number' && room.roundDurationMs > 0;
    const endsAt = hasLimit ? now + room.roundDurationMs : null;

    room.phase = 'playing';
    room.roundResult = null;
    room.currentRound = {
      roundNumber: room.roundNumber,
      cards,
      targetNumber: roundTarget,
      sampleSolution: solutions[0] ?? sampleSolution,
      alternateSolution: solutions[1] ?? null,
      solutionCount: totalFound || (sampleSolution ? 1 : 0),
      skipVotes: new Set(),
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
    for (const p of room.players) {
      p.streak = 0;
    }

    room.phase = 'round_over';
    room.roundResult = {
      outcome: 'timeout',
      reason: 'timeout',
      winnerId: null,
      winnerNickname: null,
      winningExpression: null,
      revealedSolution: room.currentRound.sampleSolution,
      alternateSolution: room.currentRound.alternateSolution,
      solutionCount: room.currentRound.solutionCount,
      targetNumber: room.currentRound.targetNumber,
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
        bestStreak: p.bestStreak,
        isHost: p.id === room.hostId,
        connected: p.connected
      }))
      .sort((a, b) => b.score - a.score || a.nickname.localeCompare(b.nickname));

    const topScore = standings[0]?.score ?? 0;
    const winners = standings.filter((p) => p.score === topScore);
    const mvpAwards = this.#computeMvpAwards(room.players);

    room.matchResult = {
      isTie: winners.length > 1,
      topScore,
      winners,
      standings,
      mvpAwards
    };

    this.onRoomUpdated(room);
  }

  #computeMvpAwards(players) {
    const awards = [];

    // Fastest Finger: lowest single solveTimeMs
    let fastestPlayer = null;
    let fastestMs = Infinity;
    for (const p of players) {
      if (p.solveTimesMs.length > 0) {
        const best = Math.min(...p.solveTimesMs);
        if (best < fastestMs) {
          fastestMs = best;
          fastestPlayer = p;
        }
      }
    }
    if (fastestPlayer) {
      awards.push({
        id: 'fastest_finger',
        title: 'Fastest Finger',
        playerId: fastestPlayer.id,
        nickname: fastestPlayer.nickname,
        value: fastestMs
      });
    }

    // Streak Master: highest bestStreak >= 2
    let streakPlayer = null;
    let topStreak = 1;
    for (const p of players) {
      if (p.bestStreak > topStreak) {
        topStreak = p.bestStreak;
        streakPlayer = p;
      }
    }
    if (streakPlayer && topStreak >= 2) {
      awards.push({
        id: 'streak_master',
        title: 'Streak Master',
        playerId: streakPlayer.id,
        nickname: streakPlayer.nickname,
        value: topStreak
      });
    }

    // Fraction Wizard: most fractionSolves >= 1
    let fractionPlayer = null;
    let topFractions = 0;
    for (const p of players) {
      if (p.fractionSolves > topFractions) {
        topFractions = p.fractionSolves;
        fractionPlayer = p;
      }
    }
    if (fractionPlayer && topFractions >= 1) {
      awards.push({
        id: 'fraction_wizard',
        title: 'Fraction Wizard',
        playerId: fractionPlayer.id,
        nickname: fractionPlayer.nickname,
        value: topFractions
      });
    }

    // Sharpshooter: highest accuracy with >= 1 solve
    let sharpPlayer = null;
    let bestAcc = -1;
    let bestValid = 0;
    for (const p of players) {
      if (p.validSubmissions >= 1) {
        const total = p.validSubmissions + p.wrongSubmissions;
        const acc = total > 0 ? p.validSubmissions / total : 0;
        if (acc > bestAcc || (acc === bestAcc && p.validSubmissions > bestValid)) {
          bestAcc = acc;
          bestValid = p.validSubmissions;
          sharpPlayer = p;
        }
      }
    }
    if (sharpPlayer) {
      awards.push({
        id: 'sharpshooter',
        title: 'Sharpshooter',
        playerId: sharpPlayer.id,
        nickname: sharpPlayer.nickname,
        value: Math.round(bestAcc * 100)
      });
    }

    return awards;
  }

  #createPlayer({ id, token, nickname, socketId, joinedAt }) {
    return {
      id,
      token,
      nickname,
      score: 0,
      streak: 0,
      bestStreak: 0,
      solveTimesMs: [],
      fractionSolves: 0,
      validSubmissions: 0,
      wrongSubmissions: 0,
      connected: true,
      socketId,
      joinedAt
    };
  }

  #resetPlayerStats(player) {
    player.score = 0;
    player.streak = 0;
    player.bestStreak = 0;
    player.solveTimesMs = [];
    player.fractionSolves = 0;
    player.validSubmissions = 0;
    player.wrongSubmissions = 0;
  }

  #resolveRoundDuration(roundDurationMs, fallback) {
    if (roundDurationMs === null || roundDurationMs === 0) {
      return null;
    }
    if (
      typeof roundDurationMs === 'number' &&
      Number.isFinite(roundDurationMs) &&
      roundDurationMs >= 5_000 &&
      roundDurationMs <= 600_000
    ) {
      return Math.floor(roundDurationMs);
    }
    return fallback;
  }

  #resolveDifficulty(difficulty, fallback) {
    return DIFFICULTIES.includes(difficulty) ? difficulty : fallback;
  }

  #resolveTargetMode(targetMode, fallback) {
    if (targetMode === 'random' || targetMode === 'fixed') {
      return targetMode;
    }
    return fallback;
  }

  #resolveTargetNumber(targetNumber, fallback) {
    if (typeof targetNumber === 'number' && Number.isFinite(targetNumber)) {
      const n = Math.floor(targetNumber);
      if (n >= 1 && n <= 100) {
        return n;
      }
    }
    return fallback;
  }

  #applySettings(room, { difficulty, roundDurationMs, targetMode, targetNumber }) {
    if (difficulty !== undefined) {
      room.difficulty = this.#resolveDifficulty(difficulty, room.difficulty);
    }
    if (roundDurationMs !== undefined) {
      room.roundDurationMs = this.#resolveRoundDuration(
        roundDurationMs,
        room.roundDurationMs
      );
    }
    if (targetMode !== undefined) {
      room.targetMode = this.#resolveTargetMode(targetMode, room.targetMode);
    }
    if (targetNumber !== undefined) {
      room.targetNumber = this.#resolveTargetNumber(
        targetNumber,
        room.targetNumber
      );
    }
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
