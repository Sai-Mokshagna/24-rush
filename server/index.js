import crypto from 'node:crypto';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { Server as SocketIOServer } from 'socket.io';
import { evaluateSubmission, getDailyChallenge } from './game24.js';
import { RoomManager } from './roomManager.js';
import { ACHIEVEMENTS, ProfileStore, getLevelInfo } from './profileStore.js';

const ALLOWED_REACTIONS = ['👏', '🤯', '🔥', '😅'];

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DIST_DIR = path.resolve(__dirname, '../dist');
const SESSION_COOKIE = '24rush_session';

function parseCookies(header = '') {
  const cookies = {};
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) {
      cookies[key] = decodeURIComponent(val);
    }
  }
  return cookies;
}

function serializeUserResponse(record) {
  if (!record) return null;
  return {
    sub: record.sub,
    name: record.name,
    email: record.email,
    picture: record.picture,
    stats: record.stats,
    levelInfo: getLevelInfo(record.stats?.xp ?? 0)
  };
}

export function createAppServer(options = {}) {
  const app = express();
  const server = http.createServer(app);
  const io = new SocketIOServer(server, {
    cors: options.cors ?? { origin: '*' }
  });

  const profileStore = options.profileStore ?? new ProfileStore();

  const roomManager = new RoomManager({
    ...options,
    onRoomUpdated: (room) => {
      io.to(room.code).emit('room_state', roomManager.serializeRoom(room));
    }
  });

  app.use(express.json());

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, service: '24-rush' });
  });

  app.get('/api/config', (_req, res) => {
    res.json({
      ok: true,
      googleEnabled: profileStore.isGoogleEnabled(),
      googleClientId: profileStore.isGoogleEnabled()
        ? profileStore.googleClientId
        : null,
      achievements: ACHIEVEMENTS
    });
  });

  app.get('/api/auth/me', (req, res) => {
    const cookies = parseCookies(req.headers.cookie);
    const sub = profileStore.verifySessionToken(cookies[SESSION_COOKIE]);
    const record = sub ? profileStore.getProfile(sub) : null;
    res.json({ ok: true, user: serializeUserResponse(record) });
  });

  app.post('/api/auth/google', async (req, res) => {
    try {
      const { credential, guestStats } = req.body ?? {};
      if (!credential) {
        res.status(400).json({ ok: false, error: 'Missing Google credential' });
        return;
      }
      const googleUser = await profileStore.verifyGoogleCredential(credential);
      const record = profileStore.upsertGoogleUser(googleUser, guestStats);
      const token = profileStore.signSessionToken(record.sub);
      res.cookie(SESSION_COOKIE, token, {
        httpOnly: true,
        sameSite: 'lax',
        secure: process.env.NODE_ENV === 'production',
        maxAge: 30 * 24 * 60 * 60 * 1000,
        path: '/'
      });
      res.json({ ok: true, user: serializeUserResponse(record) });
    } catch (err) {
      res.status(401).json({
        ok: false,
        error: err.message || 'Google sign-in failed'
      });
    }
  });

  app.post('/api/auth/logout', (_req, res) => {
    res.clearCookie(SESSION_COOKIE, { path: '/' });
    res.json({ ok: true });
  });

  app.post('/api/profile/sync', (req, res) => {
    const cookies = parseCookies(req.headers.cookie);
    const sub = profileStore.verifySessionToken(cookies[SESSION_COOKIE]);
    if (!sub) {
      res.status(401).json({ ok: false, error: 'Not signed in' });
      return;
    }
    const updated = profileStore.updateStats(sub, req.body?.stats);
    if (!updated) {
      res.status(404).json({ ok: false, error: 'Profile not found' });
      return;
    }
    res.json({ ok: true, user: serializeUserResponse(updated) });
  });

  app.get('/api/rooms/:code', (req, res) => {
    const info = roomManager.getRoomInfo(req.params.code);
    if (!info) {
      res.status(404).json({ ok: false, error: 'Room not found' });
      return;
    }
    res.json({ ok: true, room: info });
  });

  app.get('/api/leaderboard', (_req, res) => {
    const today = getDailyChallenge().date;
    res.json({
      ok: true,
      global: profileStore.getGlobalLeaderboard(),
      daily: {
        date: today,
        leaderboard: profileStore.getDailyLeaderboard(today)
      }
    });
  });

  app.get('/api/daily', (_req, res) => {
    const daily = getDailyChallenge();
    res.json({
      ok: true,
      date: daily.date,
      cards: daily.cards,
      targetNumber: daily.targetNumber,
      difficulty: daily.difficulty
    });
  });

  app.post('/api/daily/submit', (req, res) => {
    const { expression: rawExpression, usedCardIds, tokens, solveTimeMs, nickname, guestId } =
      req.body ?? {};
    const daily = getDailyChallenge();
    const submittedExpr =
      typeof rawExpression === 'string' && rawExpression.trim()
        ? rawExpression
        : Array.isArray(tokens)
          ? tokens
              .map((t) =>
                t && typeof t === 'object'
                  ? (t.numericValue ?? t.label ?? t.value ?? t.op ?? String(t))
                  : String(t)
              )
              .join(' ')
          : '';
    const evalResult = evaluateSubmission(
      submittedExpr,
      daily.cards,
      Array.isArray(usedCardIds) ? usedCardIds : null,
      daily.targetNumber
    );
    const isValid = Boolean(evalResult?.ok ?? evalResult?.valid);
    if (!isValid) {
      res.json({
        ok: true,
        valid: false,
        error: evalResult?.error || 'Invalid solution'
      });
      return;
    }

    const cookies = parseCookies(req.headers.cookie);
    const sub = profileStore.verifySessionToken(cookies[SESSION_COOKIE]);
    const userRecord = sub ? profileStore.getProfile(sub) : null;
    const cleanNickname =
      typeof nickname === 'string' && nickname.trim()
        ? nickname.trim().slice(0, 20)
        : 'Guest';
    const playerKey = userRecord
      ? userRecord.sub
      : `guest:${guestId || cleanNickname}`;
    const displayNickname = userRecord ? userRecord.name : cleanNickname;
    const picture = userRecord ? userRecord.picture : '';
    const safeSolveTimeMs = Math.max(0, Math.round(Number(solveTimeMs) || 0));
    const expression =
      evalResult?.expression ??
      (typeof tokens === 'string'
        ? tokens
        : Array.isArray(tokens)
          ? tokens
              .map((t) =>
                t && typeof t === 'object'
                  ? (t.label ?? t.value ?? t.op ?? String(t))
                  : String(t)
              )
              .join(' ')
          : '');

    profileStore.recordDailySolve({
      dateStr: daily.date,
      playerKey,
      nickname: displayNickname,
      picture,
      solveTimeMs: safeSolveTimeMs,
      expression
    });

    res.json({
      ok: true,
      valid: true,
      solveTimeMs: safeSolveTimeMs,
      sampleSolution: daily.sampleSolution,
      alternateSolution: daily.alternateSolution,
      solutionCount: daily.solutionCount,
      leaderboard: profileStore.getDailyLeaderboard(daily.date)
    });
  });

  const distDir = options.distDir ?? DIST_DIR;
  if (fs.existsSync(distDir)) {
    app.use(express.static(distDir));
    app.get('/{*splat}', (req, res, next) => {
      if (req.path.startsWith('/api/') || req.path.startsWith('/socket.io/')) {
        next();
        return;
      }
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  io.on('connection', (socket) => {
    const respond = (cb, payload) => {
      if (typeof cb === 'function') {
        cb(payload);
      }
    };

    const leavePreviousRoomIfNeeded = () => {
      const { roomCode, playerId } = socket.data;
      if (roomCode && playerId) {
        socket.leave(roomCode);
        roomManager.leaveRoom({ roomCode, playerId });
        socket.data.roomCode = null;
        socket.data.playerId = null;
      }
    };

    socket.on('create_room', (payload = {}, cb) => {
      leavePreviousRoomIfNeeded();
      const result = roomManager.createRoom({
        nickname: payload.nickname,
        socketId: socket.id,
        roundDurationMs: payload.roundDurationMs,
        difficulty: payload.difficulty,
        targetMode: payload.targetMode,
        targetNumber: payload.targetNumber
      });
      if (!result.ok) {
        respond(cb, result);
        return;
      }
      socket.data.roomCode = result.roomCode;
      socket.data.playerId = result.playerId;
      socket.join(result.roomCode);
      respond(cb, result);
      socket.emit('room_state', result.state);
    });

    socket.on('join_room', (payload = {}, cb) => {
      leavePreviousRoomIfNeeded();
      const result = roomManager.joinRoom({
        roomCode: payload.roomCode,
        nickname: payload.nickname,
        socketId: socket.id
      });
      if (!result.ok) {
        respond(cb, result);
        return;
      }
      socket.data.roomCode = result.roomCode;
      socket.data.playerId = result.playerId;
      socket.join(result.roomCode);
      respond(cb, result);
    });

    socket.on('rejoin_room', (payload = {}, cb) => {
      const result = roomManager.rejoinRoom({
        roomCode: payload.roomCode,
        playerToken: payload.playerToken,
        socketId: socket.id
      });
      if (!result.ok) {
        respond(cb, result);
        return;
      }
      socket.data.roomCode = result.roomCode;
      socket.data.playerId = result.playerId;
      socket.join(result.roomCode);
      respond(cb, result);
    });

    socket.on('start_game', (_payload = {}, cb) => {
      const { roomCode, playerId } = socket.data;
      if (!roomCode || !playerId) {
        respond(cb, { ok: false, error: 'Not in a room' });
        return;
      }
      const result = roomManager.startMatch({ roomCode, playerId });
      respond(cb, result);
    });

    socket.on('submit_answer', (payload = {}, cb) => {
      const { roomCode, playerId } = socket.data;
      if (!roomCode || !playerId) {
        respond(cb, { ok: false, error: 'Not in a room' });
        return;
      }
      const result = roomManager.submitAnswer({
        roomCode,
        playerId,
        expression: payload.expression,
        usedCardIds: payload.usedCardIds ?? null
      });
      respond(cb, result);
    });

    socket.on('update_room_settings', (payload = {}, cb) => {
      const { roomCode, playerId } = socket.data;
      if (!roomCode || !playerId) {
        respond(cb, { ok: false, error: 'Not in a room' });
        return;
      }
      const result = roomManager.updateSettings({
        roomCode,
        playerId,
        ...payload
      });
      respond(cb, result);
    });

    socket.on('play_again', (payload = {}, cb) => {
      const { roomCode, playerId } = socket.data;
      if (!roomCode || !playerId) {
        respond(cb, { ok: false, error: 'Not in a room' });
        return;
      }
      const result = roomManager.playAgain({
        roomCode,
        playerId,
        difficulty: payload?.difficulty,
        roundDurationMs: payload?.roundDurationMs,
        targetMode: payload?.targetMode,
        targetNumber: payload?.targetNumber
      });
      respond(cb, result);
    });

    socket.on('vote_skip', (_payload = {}, cb) => {
      const { roomCode, playerId } = socket.data;
      if (!roomCode || !playerId) {
        respond(cb, { ok: false, error: 'Not in a room' });
        return;
      }
      const result = roomManager.voteSkip({ roomCode, playerId });
      respond(cb, result);
    });

    socket.on('send_reaction', (payload = {}, cb) => {
      const { roomCode, playerId } = socket.data;
      if (!roomCode || !playerId) {
        respond(cb, { ok: false, error: 'Not in a room' });
        return;
      }
      if (!ALLOWED_REACTIONS.includes(payload?.emoji)) {
        respond(cb, { ok: false, error: 'Invalid reaction' });
        return;
      }
      const room = roomManager.rooms?.get(roomCode);
      const player = room?.players?.find((p) => p.id === playerId);
      const nickname = player?.nickname ?? 'Player';
      io.to(roomCode).emit('room_reaction', {
        id: crypto.randomUUID(),
        playerId,
        nickname,
        emoji: payload.emoji,
        timestamp: Date.now()
      });
      respond(cb, { ok: true });
    });

    socket.on('leave_room', (_payload = {}, cb) => {
      const { roomCode, playerId } = socket.data;
      if (!roomCode || !playerId) {
        respond(cb, { ok: true });
        return;
      }
      socket.leave(roomCode);
      const result = roomManager.leaveRoom({ roomCode, playerId });
      socket.data.roomCode = null;
      socket.data.playerId = null;
      respond(cb, result);
    });

    socket.on('disconnect', () => {
      roomManager.handleDisconnect(socket.id);
    });
  });

  const close = async () => {
    roomManager.dispose();
    await new Promise((resolve) => io.close(() => resolve()));
    if (server.listening) {
      await new Promise((resolve) => server.close(() => resolve()));
    }
  };

  return { app, server, io, roomManager, close };
}

const isDirectRun =
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  const port = Number(process.env.PORT) || 3000;
  const { server } = createAppServer();
  server.listen(port, '0.0.0.0', () => {
    console.log(`24 Rush server listening on http://localhost:${port}`);
  });
}
