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
    friendCode: record.friendCode,
    stats: record.stats,
    levelInfo: getLevelInfo(record.stats?.xp ?? 0)
  };
}

export function createAppServer(options = {}) {
  const app = express();
  app.set('trust proxy', 1);
  const server = http.createServer(app);
  const io = new SocketIOServer(server, {
    cors: options.cors ?? { origin: true, credentials: true }
  });

  const profileStore = options.profileStore ?? new ProfileStore();
  const onlineUsers = new Map(); // sub -> Set<Socket>
  const userActiveRooms = new Map(); // sub -> roomCode

  const buildFriendsPayload = (sub) => {
    const overview = profileStore.getFriendsOverview(sub);
    if (!overview) return null;
    return {
      ...overview,
      friends: overview.friends.map((f) => {
        const sockets = onlineUsers.get(f.sub);
        const activeCode = userActiveRooms.get(f.sub) ?? null;
        const activeRoom = activeCode ? roomManager.getRoomInfo(activeCode) : null;
        return {
          ...f,
          online: Boolean(sockets && sockets.size > 0),
          activeRoom
        };
      })
    };
  };

  const emitToSub = (sub, event, payload) => {
    const sockets = onlineUsers.get(sub);
    if (!sockets) return;
    for (const sock of sockets) {
      sock.emit(event, payload);
    }
  };

  const notifyFriendsState = (sub, extraSubs = []) => {
    const targets = new Set([sub, ...extraSubs]);
    const rec = profileStore.getProfile(sub);
    if (rec?.friends) {
      for (const fSub of rec.friends) {
        targets.add(fSub);
      }
    }
    for (const targetSub of targets) {
      if (!targetSub || !onlineUsers.has(targetSub)) continue;
      const payload = buildFriendsPayload(targetSub);
      if (payload) {
        emitToSub(targetSub, 'friends_state', payload);
      }
    }
  };

  const extractTokenFromRequest = (req) => {
    const authHeader = req.headers.authorization;
    if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
      return authHeader.slice(7).trim();
    }
    const cookies = parseCookies(req.headers.cookie);
    return cookies[SESSION_COOKIE] || null;
  };

  const resolveUserFromToken = (token) => {
    const payload = profileStore.verifySessionPayload(token);
    if (!payload?.sub) return null;
    let rec = profileStore.getProfile(payload.sub);
    if (!rec && payload.name) {
      rec = profileStore.upsertGoogleUser({
        sub: payload.sub,
        name: payload.name,
        email: payload.email || '',
        picture: payload.picture || ''
      });
    }
    return rec;
  };

  const getSessionSub = (req) => {
    const rec = resolveUserFromToken(extractTokenFromRequest(req));
    return rec?.sub ?? null;
  };

  const roomManager = new RoomManager({
    ...options,
    onRoomUpdated: (room) => {
      io.to(room.code).emit('room_state', roomManager.serializeRoom(room));
    }
  });

  app.use((req, res, next) => {
    const origin = req.headers.origin;
    if (origin) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader(
        'Access-Control-Allow-Methods',
        'GET,POST,PUT,DELETE,OPTIONS'
      );
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    }
    if (req.method === 'OPTIONS') {
      res.sendStatus(204);
      return;
    }
    next();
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
    const record = resolveUserFromToken(extractTokenFromRequest(req));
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
      const token = profileStore.signSessionToken(record);
      const isHttps =
        req.secure || req.headers['x-forwarded-proto'] === 'https';
      const isCrossOrigin = Boolean(
        req.headers.origin &&
          !req.headers.origin.includes(req.headers.host || '')
      );
      res.cookie(SESSION_COOKIE, token, {
        httpOnly: true,
        sameSite: isCrossOrigin && isHttps ? 'none' : 'lax',
        secure: isHttps,
        maxAge: 30 * 24 * 60 * 60 * 1000,
        path: '/'
      });
      res.json({
        ok: true,
        sessionToken: token,
        user: serializeUserResponse(record)
      });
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

  app.get('/api/friends', (req, res) => {
    const sub = getSessionSub(req);
    if (!sub) {
      res.status(401).json({ ok: false, error: 'Sign in with Google to use Friends' });
      return;
    }
    const payload = buildFriendsPayload(sub);
    if (!payload) {
      res.status(404).json({ ok: false, error: 'Profile not found' });
      return;
    }
    res.json({ ok: true, ...payload });
  });

  app.post('/api/friends/request', (req, res) => {
    const sub = getSessionSub(req);
    if (!sub) {
      res.status(401).json({ ok: false, error: 'Sign in with Google to add friends' });
      return;
    }
    const result = profileStore.sendFriendRequest(sub, req.body?.query);
    if (!result.ok) {
      res.status(400).json(result);
      return;
    }
    notifyFriendsState(sub, [result.targetSub, result.friendSub].filter(Boolean));
    res.json({ ...result, ...buildFriendsPayload(sub) });
  });

  app.post('/api/friends/respond', (req, res) => {
    const sub = getSessionSub(req);
    if (!sub) {
      res.status(401).json({ ok: false, error: 'Sign in with Google to respond' });
      return;
    }
    const { fromSub, accept } = req.body ?? {};
    const result = profileStore.respondFriendRequest(sub, fromSub, Boolean(accept));
    if (!result.ok) {
      res.status(400).json(result);
      return;
    }
    notifyFriendsState(sub, [fromSub].filter(Boolean));
    res.json({ ...result, ...buildFriendsPayload(sub) });
  });

  app.delete('/api/friends/:friendSub', (req, res) => {
    const sub = getSessionSub(req);
    if (!sub) {
      res.status(401).json({ ok: false, error: 'Not signed in' });
      return;
    }
    const result = profileStore.removeFriend(sub, req.params.friendSub);
    if (!result.ok) {
      res.status(400).json(result);
      return;
    }
    notifyFriendsState(sub, [req.params.friendSub]);
    res.json({ ...result, ...buildFriendsPayload(sub) });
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

    const registerSocketUser = (sub) => {
      const prevSub = socket.data.sub;
      if (prevSub && prevSub !== sub) {
        const prevSet = onlineUsers.get(prevSub);
        if (prevSet) {
          prevSet.delete(socket);
          if (prevSet.size === 0) {
            onlineUsers.delete(prevSub);
            userActiveRooms.delete(prevSub);
          }
        }
        notifyFriendsState(prevSub);
      }
      socket.data.sub = sub || null;
      if (sub && profileStore.getProfile(sub)) {
        if (!onlineUsers.has(sub)) {
          onlineUsers.set(sub, new Set());
        }
        onlineUsers.get(sub).add(socket);
        if (socket.data.roomCode) {
          userActiveRooms.set(sub, socket.data.roomCode);
        }
        notifyFriendsState(sub);
      }
    };

    const initialCookies = parseCookies(socket.handshake.headers?.cookie);
    const initialToken =
      socket.handshake.auth?.token || initialCookies[SESSION_COOKIE] || null;
    const initialUser = resolveUserFromToken(initialToken);
    if (initialUser?.sub) {
      registerSocketUser(initialUser.sub);
    }

    socket.on('auth_refresh', (payload = {}, cb) => {
      const cookieHeader = socket.handshake.headers?.cookie;
      const cookies = parseCookies(cookieHeader);
      const cookieSub = profileStore.verifySessionToken(cookies[SESSION_COOKIE]);
      const nextSub = payload?.signedOut ? null : cookieSub;
      registerSocketUser(nextSub);
      respond(cb, { ok: true, friendsState: nextSub ? buildFriendsPayload(nextSub) : null });
    });

    socket.on('invite_friend', (payload = {}, cb) => {
      const fromSub = socket.data.sub;
      if (!fromSub) {
        respond(cb, { ok: false, error: 'Sign in with Google to invite friends' });
        return;
      }
      const sender = profileStore.getProfile(fromSub);
      const { toSub, roomCode } = payload ?? {};
      if (!sender || !sender.friends?.includes(toSub)) {
        respond(cb, { ok: false, error: 'Player is not in your friends list' });
        return;
      }
      const code = roomManager.normalizeRoomCode(roomCode || socket.data.roomCode);
      const roomInfo = code ? roomManager.getRoomInfo(code) : null;
      if (!roomInfo) {
        respond(cb, { ok: false, error: 'Create or join a room first before inviting' });
        return;
      }
      const targetSockets = onlineUsers.get(toSub);
      if (!targetSockets || targetSockets.size === 0) {
        respond(cb, { ok: false, error: 'Friend is currently offline' });
        return;
      }
      emitToSub(toSub, 'room_invite', {
        id: crypto.randomUUID(),
        fromSub,
        fromName: sender.name,
        fromPicture: sender.picture || '',
        roomCode: roomInfo.roomCode,
        playerCount: roomInfo.playerCount,
        maxPlayers: roomInfo.maxPlayers,
        phase: roomInfo.phase,
        sentAt: Date.now()
      });
      respond(cb, { ok: true });
    });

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
      if (socket.data.sub) {
        userActiveRooms.set(socket.data.sub, result.roomCode);
        notifyFriendsState(socket.data.sub);
      }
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
      if (socket.data.sub) {
        userActiveRooms.set(socket.data.sub, result.roomCode);
        notifyFriendsState(socket.data.sub);
      }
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
      if (socket.data.sub) {
        userActiveRooms.set(socket.data.sub, result.roomCode);
        notifyFriendsState(socket.data.sub);
      }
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
      if (socket.data.sub) {
        userActiveRooms.delete(socket.data.sub);
        notifyFriendsState(socket.data.sub);
      }
      respond(cb, result);
    });

    socket.on('kick_player', (payload = {}, cb) => {
      const { roomCode, playerId } = socket.data;
      if (!roomCode || !playerId) {
        respond(cb, { ok: false, error: 'Not in a room' });
        return;
      }
      const result = roomManager.kickPlayer({
        roomCode,
        hostId: playerId,
        targetPlayerId: payload.targetPlayerId
      });
      if (!result.ok) {
        respond(cb, result);
        return;
      }
      const kickedSocketId = result.kickedPlayer?.socketId;
      if (kickedSocketId) {
        const kickedSocket = io.sockets.sockets.get(kickedSocketId);
        if (kickedSocket) {
          kickedSocket.emit('kicked_from_room', {
            roomCode,
            reason: 'You were removed from the room by the host.'
          });
          kickedSocket.leave(roomCode);
          kickedSocket.data.roomCode = null;
          kickedSocket.data.playerId = null;
          if (kickedSocket.data.sub) {
            userActiveRooms.delete(kickedSocket.data.sub);
            notifyFriendsState(kickedSocket.data.sub);
          }
        }
      }
      respond(cb, { ok: true, state: result.state });
    });

    socket.on('disconnect', () => {
      roomManager.handleDisconnect(socket.id);
      const sub = socket.data.sub;
      if (sub) {
        const set = onlineUsers.get(sub);
        if (set) {
          set.delete(socket);
          if (set.size === 0) {
            onlineUsers.delete(sub);
            userActiveRooms.delete(sub);
          }
        }
        notifyFriendsState(sub);
      }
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
