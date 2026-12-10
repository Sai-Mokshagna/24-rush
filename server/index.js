import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { Server as SocketIOServer } from 'socket.io';
import { RoomManager } from './roomManager.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DIST_DIR = path.resolve(__dirname, '../dist');

export function createAppServer(options = {}) {
  const app = express();
  const server = http.createServer(app);
  const io = new SocketIOServer(server, {
    cors: options.cors ?? { origin: '*' }
  });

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

  app.get('/api/rooms/:code', (req, res) => {
    const info = roomManager.getRoomInfo(req.params.code);
    if (!info) {
      res.status(404).json({ ok: false, error: 'Room not found' });
      return;
    }
    res.json({ ok: true, room: info });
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
        roundDurationMs: payload.roundDurationMs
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

    socket.on('play_again', (_payload = {}, cb) => {
      const { roomCode, playerId } = socket.data;
      if (!roomCode || !playerId) {
        respond(cb, { ok: false, error: 'Not in a room' });
        return;
      }
      const result = roomManager.playAgain({ roomCode, playerId });
      respond(cb, result);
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
