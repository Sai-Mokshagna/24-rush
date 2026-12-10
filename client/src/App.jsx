import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { io } from 'socket.io-client';
import {
  DEFAULT_ACHIEVEMENTS,
  applyMatchComplete,
  applyRoundWin,
  getLevelInfo,
  loadLocalStats,
  mergeStats,
  saveLocalStats
} from './progression.js';

const SESSION_KEY = '24rush.session.v1';
const THEME_KEY = '24rush.theme.v1';

function loadSavedTheme() {
  try {
    const saved = window.localStorage.getItem(THEME_KEY);
    return saved === 'felt' || saved === 'paper' ? saved : 'paper';
  } catch {
    return 'paper';
  }
}

function getRoomCodeFromUrl() {
  const params = new URLSearchParams(window.location.search);
  const queryCode = params.get('room');
  if (queryCode) {
    return queryCode.trim().toUpperCase();
  }
  const match = window.location.pathname.match(/^\/room\/([A-Za-z0-9]+)/);
  return match ? match[1].toUpperCase() : '';
}

function loadSavedSession() {
  try {
    const raw = window.sessionStorage.getItem(SESSION_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function saveSession(session) {
  try {
    if (session) {
      window.sessionStorage.setItem(SESSION_KEY, JSON.stringify(session));
    } else {
      window.sessionStorage.removeItem(SESSION_KEY);
    }
  } catch {
    // Ignore storage errors in restricted environments
  }
}

function formatTokens(tokens) {
  let out = '';
  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i];
    const prev = tokens[i - 1];
    if (tok.type === 'op') {
      out += ` ${tok.value} `;
    } else if (tok.type === 'paren' && tok.value === '(') {
      if (prev && prev.type === 'op') {
        out += '(';
      } else {
        out += '(';
      }
    } else if (tok.type === 'paren' && tok.value === ')') {
      out += ')';
    } else if (tok.type === 'card') {
      out += String(tok.numericValue);
    }
  }
  return out;
}

function validateExpressionTokens(tokens) {
  if (tokens.length === 0) {
    return { valid: false, hint: 'Tap cards and operators to build 24.' };
  }

  let expectingOperand = true;
  let depth = 0;

  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i];
    if (tok.type === 'card') {
      if (!expectingOperand) {
        return {
          valid: false,
          hint: 'Missing operator between numbers or after ")".'
        };
      }
      expectingOperand = false;
    } else if (tok.type === 'op') {
      if (expectingOperand) {
        return {
          valid: false,
          hint: `Operator "${tok.value}" needs a card or "(" before it.`
        };
      }
      expectingOperand = true;
    } else if (tok.type === 'paren' && tok.value === '(') {
      if (!expectingOperand) {
        return {
          valid: false,
          hint: 'Add an operator before "(". '
        };
      }
      depth += 1;
      expectingOperand = true;
    } else if (tok.type === 'paren' && tok.value === ')') {
      if (expectingOperand) {
        return {
          valid: false,
          hint: 'Remove empty "()" or add a card before ")".'
        };
      }
      if (depth === 0) {
        return {
          valid: false,
          hint: 'Unmatched ")" — remove it or add a matching "(". '
        };
      }
      depth -= 1;
      expectingOperand = false;
    }
  }

  if (depth > 0) {
    return {
      valid: false,
      hint: `Close ${depth} remaining ")" before submitting.`
    };
  }

  if (expectingOperand) {
    return {
      valid: false,
      hint: 'Expression cannot end with an operator.'
    };
  }

  return { valid: true, hint: '' };
}

export default function App() {
  const [theme, setTheme] = useState(() => loadSavedTheme());
  const [inviteCode, setInviteCode] = useState(() => getRoomCodeFromUrl());
  const socketRef = useRef(null);

  const [connected, setConnected] = useState(false);
  const [room, setRoom] = useState(null);
  const [playerId, setPlayerId] = useState(null);
  const [clockOffsetMs, setClockOffsetMs] = useState(0);
  const [nowMs, setNowMs] = useState(() => Date.now());

  // Landing state
  const [createNickname, setCreateNickname] = useState('');
  const [roundDurationMs, setRoundDurationMs] = useState(60000);
  const [difficulty, setDifficulty] = useState('all');
  const [joinNickname, setJoinNickname] = useState('');
  const [joinRoomCode, setJoinRoomCode] = useState(() => getRoomCodeFromUrl());
  const [inviteStatus, setInviteStatus] = useState(null);
  const [lobbyError, setLobbyError] = useState('');
  const [busyAction, setBusyAction] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);

  // Profile, Google Sign-In, Levels & Achievements
  const [stats, setStats] = useState(() => loadLocalStats());
  const [googleConfig, setGoogleConfig] = useState({
    googleEnabled: false,
    googleClientId: null,
    achievements: DEFAULT_ACHIEVEMENTS
  });
  const [googleUser, setGoogleUser] = useState(null);
  const [showAchievements, setShowAchievements] = useState(false);
  const [achievementToast, setAchievementToast] = useState(null);
  const googleBtnRef = useRef(null);
  const processedOutcomeRef = useRef('');
  const matchRoundWinsRef = useRef(0);

  // Gameplay expression builder state (private per player)
  const [tokens, setTokens] = useState([]);
  const [cursorIndex, setCursorIndex] = useState(0);
  const [privateFeedback, setPrivateFeedback] = useState(null);
  const [submitting, setSubmitting] = useState(false);

  const lastRoundKeyRef = useRef('');

  // Check invited room code on mount if not restoring a different session
  useEffect(() => {
    if (!inviteCode) {
      return;
    }
    let cancelled = false;
    fetch(`/api/rooms/${encodeURIComponent(inviteCode)}`)
      .then((res) => res.json())
      .then((data) => {
        if (cancelled) return;
        if (data.ok) {
          setInviteStatus({ ok: true, room: data.room });
        } else {
          setInviteStatus({
            ok: false,
            error: `Room ${inviteCode} was not found or has ended.`
          });
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [inviteCode]);

  // Load Google Auth config and current signed-in profile
  useEffect(() => {
    let cancelled = false;
    Promise.all([
      fetch('/api/config').then((r) => r.json()).catch(() => null),
      fetch('/api/auth/me').then((r) => r.json()).catch(() => null)
    ]).then(([cfg, auth]) => {
      if (cancelled) return;
      if (cfg?.ok) {
        setGoogleConfig({
          googleEnabled: Boolean(cfg.googleEnabled),
          googleClientId: cfg.googleClientId || null,
          achievements: cfg.achievements || DEFAULT_ACHIEVEMENTS
        });
      }
      if (auth?.ok && auth.user) {
        setGoogleUser(auth.user);
        setStats((prev) => {
          const merged = mergeStats(prev, auth.user.stats);
          saveLocalStats(merged);
          return merged;
        });
        setCreateNickname((prev) => prev || auth.user.name || '');
        setJoinNickname((prev) => prev || auth.user.name || '');
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const syncProfileIfSignedIn = useCallback(
    (nextStats) => {
      if (!googleUser) return;
      fetch('/api/profile/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ stats: nextStats })
      })
        .then((r) => r.json())
        .then((data) => {
          if (data?.ok && data.user) {
            setGoogleUser(data.user);
          }
        })
        .catch(() => {});
    },
    [googleUser]
  );

  // Render Google Sign-In button when GIS script & client ID are available
  useEffect(() => {
    if (!googleConfig.googleEnabled || !googleConfig.googleClientId || googleUser) {
      return undefined;
    }
    let timerId = null;
    const initGoogleButton = () => {
      const gsi = window.google?.accounts?.id;
      if (!gsi || !googleBtnRef.current) {
        timerId = window.setTimeout(initGoogleButton, 300);
        return;
      }
      gsi.initialize({
        client_id: googleConfig.googleClientId,
        callback: async (response) => {
          try {
            const res = await fetch('/api/auth/google', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                credential: response.credential,
                guestStats: loadLocalStats()
              })
            });
            const data = await res.json();
            if (data?.ok && data.user) {
              setGoogleUser(data.user);
              const merged = mergeStats(loadLocalStats(), data.user.stats);
              saveLocalStats(merged);
              setStats(merged);
              setCreateNickname((prev) => prev || data.user.name || '');
              setJoinNickname((prev) => prev || data.user.name || '');
            }
          } catch {
            // Ignore transient sign-in failure
          }
        }
      });
      googleBtnRef.current.innerHTML = '';
      gsi.renderButton(googleBtnRef.current, {
        theme: 'outline',
        size: 'medium',
        text: 'signin_with',
        shape: 'pill'
      });
    };
    initGoogleButton();
    return () => {
      if (timerId) window.clearTimeout(timerId);
    };
  }, [googleConfig.googleEnabled, googleConfig.googleClientId, googleUser]);

  // Socket lifecycle + automatic seat restoration on refresh
  useEffect(() => {
    const socket = io({
      transports: ['websocket', 'polling']
    });
    socketRef.current = socket;

    socket.on('connect', () => {
      setConnected(true);
      const saved = loadSavedSession();
      const urlRoom = getRoomCodeFromUrl();
      const shouldRejoin =
        saved &&
        saved.roomCode &&
        saved.playerToken &&
        (!urlRoom || urlRoom === saved.roomCode);

      if (shouldRejoin) {
        socket.emit(
          'rejoin_room',
          { roomCode: saved.roomCode, playerToken: saved.playerToken },
          (res) => {
            if (res?.ok) {
              const now = Date.now();
              setNowMs(now);
              setPlayerId(res.playerId);
              setRoom(res.state);
              setClockOffsetMs(res.state.serverTime - now);
              setLobbyError('');
            } else {
              saveSession(null);
            }
          }
        );
      }
    });

    socket.on('disconnect', () => {
      setConnected(false);
    });

    socket.on('room_state', (nextState) => {
      const now = Date.now();
      setNowMs(now);
      setRoom(nextState);
      if (typeof nextState?.serverTime === 'number') {
        setClockOffsetMs(nextState.serverTime - now);
      }
    });

    return () => {
      socket.disconnect();
      socketRef.current = null;
    };
  }, []);

  // Sync URL with current room so refreshing keeps the room context cleanly
  useEffect(() => {
    if (room?.roomCode) {
      const targetUrl = `${window.location.pathname}?room=${room.roomCode}`;
      if (window.location.search !== `?room=${room.roomCode}`) {
        window.history.replaceState(null, '', targetUrl);
      }
    }
  }, [room?.roomCode]);

  // Smooth countdown ticker synchronized to serverTime
  useEffect(() => {
    if (!room || (room.phase !== 'playing' && room.phase !== 'round_over')) {
      return undefined;
    }
    setNowMs(Date.now());
    const id = window.setInterval(() => {
      setNowMs(Date.now());
    }, 200);
    return () => window.clearInterval(id);
  }, [room?.phase, room?.roundNumber]);

  // Clear local builder and private feedback whenever a new round starts or match ends
  useEffect(() => {
    const key = room ? `${room.phase}:${room.roundNumber}` : 'none';
    if (key !== lastRoundKeyRef.current) {
      if (
        room?.phase === 'playing' ||
        room?.phase === 'lobby' ||
        room?.phase === 'match_over'
      ) {
        setTokens([]);
        setCursorIndex(0);
        setPrivateFeedback(null);
        setSubmitting(false);
      }
      lastRoundKeyRef.current = key;
    }
  }, [room]);

    // Track XP & achievements on round win and match completion
  useEffect(() => {
    if (!room || !playerId) return;
    if (room.phase === 'playing' && room.roundNumber === 1) {
      matchRoundWinsRef.current = 0;
    }

    if (
      room.phase === 'round_over' &&
      room.roundResult?.outcome === 'won' &&
      room.roundResult.winnerId === playerId
    ) {
      const key = `round:${room.roomCode}:${room.roundNumber}:${room.roundResult.winnerId}`;
      if (processedOutcomeRef.current !== key) {
        processedOutcomeRef.current = key;
        matchRoundWinsRef.current += 1;
        setStats((prev) => {
          const { nextStats, newlyUnlocked, xpGained } = applyRoundWin(prev, {
            solveTimeMs: room.roundResult.solveTimeMs,
            expression: room.roundResult.winningExpression,
            difficulty: room.difficulty,
            matchRoundWins: matchRoundWinsRef.current
          });
          saveLocalStats(nextStats);
          syncProfileIfSignedIn(nextStats);
          if (newlyUnlocked.length > 0) {
            const badge = googleConfig.achievements.find(
              (a) => a.id === newlyUnlocked[0]
            );
            setAchievementToast(
              `+${xpGained} XP • Unlocked ${badge?.icon ?? '🏅'} ${badge?.title ?? newlyUnlocked[0]}!`
            );
          } else {
            setAchievementToast(`+${xpGained} XP earned!`);
          }
          return nextStats;
        });
      }
    }

    if (room.phase === 'match_over' && room.matchResult) {
      const key = `match:${room.roomCode}:${room.roundNumber}:${room.matchResult.topScore}`;
      if (processedOutcomeRef.current !== key) {
        processedOutcomeRef.current = key;
        const didWin = room.matchResult.winners?.some((w) => w.id === playerId);
        setStats((prev) => {
          const { nextStats, newlyUnlocked, xpGained } = applyMatchComplete(
            prev,
            { didWin }
          );
          saveLocalStats(nextStats);
          syncProfileIfSignedIn(nextStats);
          if (newlyUnlocked.length > 0) {
            const badge = googleConfig.achievements.find(
              (a) => a.id === newlyUnlocked[0]
            );
            setAchievementToast(
              `+${xpGained} XP • Unlocked ${badge?.icon ?? '🏆'} ${badge?.title ?? newlyUnlocked[0]}!`
            );
          }
          return nextStats;
        });
      }
    }
  }, [room, playerId, googleConfig.achievements, syncProfileIfSignedIn]);

  useEffect(() => {
    if (!achievementToast) return undefined;
    const id = window.setTimeout(() => setAchievementToast(null), 4000);
    return () => window.clearTimeout(id);
  }, [achievementToast]);

  const handleLogout = async () => {
    await fetch('/api/auth/logout', { method: 'POST' }).catch(() => {});
    setGoogleUser(null);
  };

  const levelInfo = useMemo(() => getLevelInfo(stats.xp), [stats.xp]);

  const me = useMemo(
    () => room?.players?.find((p) => p.id === playerId) ?? null,
    [room, playerId]
  );
  const isHost = Boolean(me && room && room.hostId === me.id);
  const hostPlayer = useMemo(
    () => room?.players?.find((p) => p.id === room.hostId) ?? null,
    [room]
  );

  // Derived expression builder rules
  const isPlaying = room?.phase === 'playing';
  const safeCursorIndex = Math.max(0, Math.min(cursorIndex, tokens.length));
  const syntaxCheck = useMemo(() => validateExpressionTokens(tokens), [tokens]);
  const usedCardIds = useMemo(() => {
    const set = new Set();
    for (const tok of tokens) {
      if (tok.type === 'card') {
        set.add(tok.cardId);
      }
    }
    return set;
  }, [tokens]);
  const usedCount = usedCardIds.size;

  const canTapOpenParen = isPlaying;
  const canTapCloseParen = isPlaying;
  const canTapOperator = isPlaying;
  const canUndo = isPlaying && safeCursorIndex > 0;
  const canClear = isPlaying && tokens.length > 0;
  const canSubmit =
    isPlaying && !submitting && usedCount === 4 && syntaxCheck.valid;

  const builderHint = useMemo(() => {
    if (!isPlaying) return '';
    if (tokens.length === 0) {
      return 'Tap cards and operators to build 24, or click inside the box to edit.';
    }
    if (!syntaxCheck.valid) {
      return syntaxCheck.hint;
    }
    if (usedCount === 4) {
      return 'All 4 cards used — tap Submit to check your answer.';
    }
    return `Use all 4 cards (${usedCount}/4 used).`;
  }, [isPlaying, tokens.length, syntaxCheck, usedCount]);

  const handleCreateRoom = (e) => {
    e.preventDefault();
    if (!socketRef.current || !createNickname.trim() || busyAction) return;
    setBusyAction(true);
    setLobbyError('');
    socketRef.current.emit(
      'create_room',
      { nickname: createNickname.trim(), roundDurationMs, difficulty },
      (res) => {
        setBusyAction(false);
        if (!res?.ok) {
          setLobbyError(res?.error || 'Failed to create room');
          return;
        }
        saveSession({
          roomCode: res.roomCode,
          playerToken: res.playerToken,
          nickname: createNickname.trim()
        });
        const now = Date.now();
        setNowMs(now);
        setPlayerId(res.playerId);
        setRoom(res.state);
        setClockOffsetMs(res.state.serverTime - now);
      }
    );
  };

  const handleJoinRoom = (e) => {
    e.preventDefault();
    if (
      !socketRef.current ||
      !joinNickname.trim() ||
      !joinRoomCode.trim() ||
      busyAction
    ) {
      return;
    }
    setBusyAction(true);
    setLobbyError('');
    socketRef.current.emit(
      'join_room',
      { roomCode: joinRoomCode.trim(), nickname: joinNickname.trim() },
      (res) => {
        setBusyAction(false);
        if (!res?.ok) {
          setLobbyError(res?.error || 'Failed to join room');
          return;
        }
        saveSession({
          roomCode: res.roomCode,
          playerToken: res.playerToken,
          nickname: joinNickname.trim()
        });
        const now = Date.now();
        setNowMs(now);
        setPlayerId(res.playerId);
        setRoom(res.state);
        setClockOffsetMs(res.state.serverTime - now);
      }
    );
  };

  const handleCopyInvite = async () => {
    if (!room?.roomCode) return;
    const url = `${window.location.origin}/?room=${room.roomCode}`;
    try {
      await navigator.clipboard.writeText(url);
      setCopiedLink(true);
      window.setTimeout(() => setCopiedLink(false), 2000);
    } catch {
      // Fallback copy
      const input = document.createElement('input');
      input.value = url;
      document.body.appendChild(input);
      input.select();
      document.execCommand('copy');
      document.body.removeChild(input);
      setCopiedLink(true);
      window.setTimeout(() => setCopiedLink(false), 2000);
    }
  };

  const handleStartGame = () => {
    if (!socketRef.current || !isHost) return;
    setLobbyError('');
    socketRef.current.emit('start_game', {}, (res) => {
      if (!res?.ok) {
        setLobbyError(res?.error || 'Could not start game');
      }
    });
  };

  const handlePlayAgain = () => {
    if (!socketRef.current || !isHost) return;
    setLobbyError('');
    socketRef.current.emit('play_again', {}, (res) => {
      if (!res?.ok) {
        setLobbyError(res?.error || 'Could not start rematch');
      }
    });
  };

  const handleLeaveRoom = () => {
    if (!socketRef.current) return;
    socketRef.current.emit('leave_room', {}, () => {
      saveSession(null);
      setRoom(null);
      setPlayerId(null);
      setTokens([]);
      setCursorIndex(0);
      setPrivateFeedback(null);
      setLobbyError('');
      setInviteCode('');
      setJoinRoomCode('');
      setInviteStatus(null);
      window.history.replaceState(null, '', '/');
    });
  };

  const insertTokenAtCursor = useCallback(
    (newToken) => {
      setPrivateFeedback(null);
      setTokens((prev) => {
        const idx = Math.max(0, Math.min(cursorIndex, prev.length));
        return [...prev.slice(0, idx), newToken, ...prev.slice(idx)];
      });
      setCursorIndex((prev) => prev + 1);
    },
    [cursorIndex]
  );

  const handleTapCard = useCallback(
    (card) => {
      if (!isPlaying || usedCardIds.has(card.id)) return;
      insertTokenAtCursor({
        type: 'card',
        cardId: card.id,
        label: `${card.rank}${card.symbol}`,
        numericValue: card.value
      });
    },
    [isPlaying, usedCardIds, insertTokenAtCursor]
  );

  const handleTapOp = useCallback(
    (op) => {
      if (!canTapOperator) return;
      insertTokenAtCursor({ type: 'op', value: op });
    },
    [canTapOperator, insertTokenAtCursor]
  );

  const handleTapParen = useCallback(
    (paren) => {
      if (paren === '(' && !canTapOpenParen) return;
      if (paren === ')' && !canTapCloseParen) return;
      insertTokenAtCursor({ type: 'paren', value: paren });
    },
    [canTapOpenParen, canTapCloseParen, insertTokenAtCursor]
  );

  const handleUndo = useCallback(() => {
    if (!canUndo) return;
    setPrivateFeedback(null);
    setTokens((prev) => {
      const idx = Math.max(0, Math.min(cursorIndex, prev.length));
      if (idx === 0) return prev;
      return [...prev.slice(0, idx - 1), ...prev.slice(idx)];
    });
    setCursorIndex((prev) => Math.max(0, prev - 1));
  }, [canUndo, cursorIndex]);

  const handleDeleteForward = useCallback(() => {
    if (!isPlaying || safeCursorIndex >= tokens.length) return;
    setPrivateFeedback(null);
    setTokens((prev) => {
      const idx = Math.max(0, Math.min(cursorIndex, prev.length));
      if (idx >= prev.length) return prev;
      return [...prev.slice(0, idx), ...prev.slice(idx + 1)];
    });
  }, [isPlaying, safeCursorIndex, tokens.length, cursorIndex]);

  const handleClear = useCallback(() => {
    if (!canClear) return;
    setPrivateFeedback(null);
    setTokens([]);
    setCursorIndex(0);
  }, [canClear]);

  const handleSubmit = useCallback(() => {
    if (!canSubmit || !socketRef.current) return;
    const expression = formatTokens(tokens);
    const cardIds = tokens
      .filter((t) => t.type === 'card')
      .map((t) => t.cardId);

    setSubmitting(true);
    setPrivateFeedback(null);
    socketRef.current.emit(
      'submit_answer',
      { expression, usedCardIds: cardIds },
      (res) => {
        setSubmitting(false);
        if (!res?.ok) {
          setPrivateFeedback(res?.error || 'Incorrect expression');
        }
      }
    );
  }, [canSubmit, tokens]);

  // Optional keyboard shortcuts when playing
  useEffect(() => {
    if (!isPlaying) return undefined;
    const onKeyDown = (e) => {
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement
      ) {
        return;
      }
      if (e.key === '+' || e.key === '-' || e.key === '*' || e.key === '/') {
        e.preventDefault();
        handleTapOp(e.key);
      } else if (e.key === '(' || e.key === ')') {
        e.preventDefault();
        handleTapParen(e.key);
      } else if (e.key === 'Backspace') {
        e.preventDefault();
        handleUndo();
      } else if (e.key === 'Delete') {
        e.preventDefault();
        handleDeleteForward();
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        setCursorIndex((prev) => Math.max(0, Math.min(prev, tokens.length) - 1));
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        setCursorIndex((prev) => Math.min(tokens.length, prev + 1));
      } else if (e.key === 'Home') {
        e.preventDefault();
        setCursorIndex(0);
      } else if (e.key === 'End') {
        e.preventDefault();
        setCursorIndex(tokens.length);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        handleClear();
      } else if (e.key === 'Enter') {
        e.preventDefault();
        handleSubmit();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    isPlaying,
    tokens.length,
    handleTapOp,
    handleTapParen,
    handleUndo,
    handleDeleteForward,
    handleClear,
    handleSubmit
  ]);

  const serverNow = nowMs + clockOffsetMs;
  const hasTimeLimit =
    typeof room?.roundDurationMs === 'number' && room.roundDurationMs > 0;
  const maxRoundSec = hasTimeLimit
    ? Math.ceil(room.roundDurationMs / 1000)
    : 0;
  const remainingSec =
    hasTimeLimit && room?.currentRound?.endsAt
      ? Math.min(
          maxRoundSec,
          Math.max(0, Math.ceil((room.currentRound.endsAt - serverNow) / 1000))
        )
      : 0;
  const nextRoundSec = room?.roundResult?.nextRoundAt
    ? Math.max(0, Math.ceil((room.roundResult.nextRoundAt - serverNow) / 1000))
    : 0;

  const formattedExpr = formatTokens(tokens);
  const inviteLink = room?.roomCode
    ? `${window.location.origin}/?room=${room.roomCode}`
    : '';

  const handleThemeChange = (nextTheme) => {
    setTheme(nextTheme);
    try {
      window.localStorage.setItem(THEME_KEY, nextTheme);
    } catch {
      // Ignore storage errors
    }
  };

  return (
    <div className="app-shell" data-theme={theme}>
      <div className="container">
        <header className="brand-header">
          <div className="brand-left">
            <div className="brand-badge" aria-hidden="true">
              <span className="brand-badge-num">24</span>
              <span className="brand-badge-sub">CARD</span>
            </div>
            <div>
              <h1 className="brand-title">24 Rush</h1>
              <p className="brand-subtitle">
                Use every card once with + − × ÷ ( )
              </p>
            </div>
          </div>
          <div
            className="theme-switcher"
            role="group"
            aria-label="Choose table theme"
            data-testid="theme-switcher"
          >
            <button
              type="button"
              className={`theme-btn ${theme === 'paper' ? 'active' : ''}`}
              data-testid="theme-paper-btn"
              onClick={() => handleThemeChange('paper')}
            >
              Paper Studio
            </button>
            <button
              type="button"
              className={`theme-btn ${theme === 'felt' ? 'active' : ''}`}
              data-testid="theme-felt-btn"
              onClick={() => handleThemeChange('felt')}
            >
              Green Felt
            </button>
          </div>
        </header>

        <section className="panel profile-bar" aria-label="Player level and sign-in">
          <div className="profile-left">
            <div className="level-pill" data-testid="player-level-badge">
              Lv. {levelInfo.level} • {levelInfo.title}
            </div>
            <div className="xp-wrap">
              <div className="xp-bar" aria-label="Experience progress">
                <div
                  className="xp-fill"
                  style={{
                    width: `${Math.min(100, (levelInfo.currentLevelXp / levelInfo.nextLevelXp) * 100)}%`
                  }}
                />
              </div>
              <span className="helper-note" data-testid="player-xp-text">
                {levelInfo.xp} XP ({levelInfo.currentLevelXp}/{levelInfo.nextLevelXp})
              </span>
            </div>
          </div>

          <div className="profile-right">
            <button
              type="button"
              className="btn btn-secondary btn-small"
              data-testid="toggle-achievements-btn"
              onClick={() => setShowAchievements((v) => !v)}
            >
              🏅 {stats.unlockedAchievements.length}/{googleConfig.achievements.length} Achievements
            </button>

            {googleUser ? (
              <div className="google-user-chip" data-testid="google-user-chip">
                {googleUser.picture && (
                  <img
                    src={googleUser.picture}
                    alt={googleUser.name}
                    className="google-avatar"
                    referrerPolicy="no-referrer"
                  />
                )}
                <span className="google-name">{googleUser.name}</span>
                <button
                  type="button"
                  className="btn btn-secondary btn-small"
                  data-testid="google-logout-btn"
                  onClick={handleLogout}
                >
                  Sign Out
                </button>
              </div>
            ) : googleConfig.googleEnabled ? (
              <div ref={googleBtnRef} data-testid="google-signin-btn" />
            ) : (
              <span
                className="helper-note google-setup-pill"
                data-testid="google-setup-note"
                title="Set GOOGLE_CLIENT_ID on the server to enable Google Sign-In"
              >
                Guest Mode (Set GOOGLE_CLIENT_ID for Google Sign-In)
              </span>
            )}
          </div>
        </section>

        {showAchievements && (
          <section
            className="panel form-stack"
            aria-label="Achievements and career stats"
            data-testid="achievements-panel"
          >
            <div className="lobby-header">
              <h3>Achievements &amp; Career Stats</h3>
              <span className="helper-note">
                Solved: {stats.roundsSolved} • Matches: {stats.matchesPlayed} • Wins:{' '}
                {stats.matchesWon}
                {stats.bestSolveMs
                  ? ` • Fastest: ${(stats.bestSolveMs / 1000).toFixed(1)}s`
                  : ''}
              </span>
            </div>
            <div className="achievements-grid">
              {googleConfig.achievements.map((ach) => {
                const unlocked = stats.unlockedAchievements.includes(ach.id);
                return (
                  <div
                    key={ach.id}
                    className={`achievement-card ${unlocked ? 'unlocked' : 'locked'}`}
                    data-testid={`achievement-${ach.id}`}
                  >
                    <span className="achievement-icon">{ach.icon}</span>
                    <div>
                      <div className="achievement-title">{ach.title}</div>
                      <div className="helper-note">{ach.description}</div>
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        )}

        {achievementToast && (
          <div className="alert alert-success" role="status" data-testid="achievement-toast">
            {achievementToast}
          </div>
        )}

        {!connected && (
          <div className="alert alert-info" role="status">
            Connecting to multiplayer server…
          </div>
        )}

        {lobbyError && (
          <div className="alert alert-error" role="alert">
            {lobbyError}
          </div>
        )}

        {!room && (
          <>
            {inviteCode && (
              <div
                className={`alert ${inviteStatus?.ok === false ? 'alert-error' : 'alert-info'}`}
                data-testid="invite-banner"
              >
                {inviteStatus?.ok === false
                  ? inviteStatus.error
                  : `You were invited to room ${inviteCode}. Enter your nickname below to join!`}
              </div>
            )}

            <div className="panel-grid">
              <section className="panel" aria-label="Join a room">
                <h2>Join Room</h2>
                <form className="form-stack" onSubmit={handleJoinRoom}>
                  <label className="field-label">
                    Room Code
                    <input
                      className="text-input code-input"
                      data-testid="join-room-code"
                      type="text"
                      maxLength={8}
                      placeholder="ABCDE"
                      value={joinRoomCode}
                      onChange={(e) =>
                        setJoinRoomCode(e.target.value.toUpperCase())
                      }
                    />
                  </label>
                  <label className="field-label">
                    Nickname
                    <input
                      className="text-input"
                      data-testid="join-nickname"
                      type="text"
                      maxLength={20}
                      placeholder="Your nickname"
                      value={joinNickname}
                      onChange={(e) => setJoinNickname(e.target.value)}
                    />
                  </label>
                  <button
                    type="submit"
                    className="btn btn-primary"
                    data-testid="join-room-btn"
                    disabled={
                      !connected ||
                      busyAction ||
                      !joinRoomCode.trim() ||
                      !joinNickname.trim()
                    }
                  >
                    Join Room
                  </button>
                  {(!joinRoomCode.trim() || !joinNickname.trim()) && (
                    <p className="helper-note">
                      Enter both a room code and a nickname to join.
                    </p>
                  )}
                </form>
              </section>

              <section className="panel" aria-label="Create a room">
                <h2>Host a New Room</h2>
                <form className="form-stack" onSubmit={handleCreateRoom}>
                  <label className="field-label">
                    Nickname
                    <input
                      className="text-input"
                      data-testid="create-nickname"
                      type="text"
                      maxLength={20}
                      placeholder="Host nickname"
                      value={createNickname}
                      onChange={(e) => setCreateNickname(e.target.value)}
                    />
                  </label>
                  <div className="field-label">
                    <span>Round Time Limit</span>
                    <div
                      className="time-options"
                      role="group"
                      aria-label="Round time limit"
                      data-testid="time-limit-options"
                    >
                      {[
                        { label: '30s', value: 30000 },
                        { label: '60s', value: 60000 },
                        { label: '90s', value: 90000 },
                        { label: '120s', value: 120000 },
                        { label: 'No Limit', value: null }
                      ].map((opt) => (
                        <button
                          key={opt.label}
                          type="button"
                          className={`time-chip ${roundDurationMs === opt.value ? 'active' : ''}`}
                          data-testid={`time-limit-${opt.value === null ? 'none' : opt.value / 1000}`}
                          onClick={() => setRoundDurationMs(opt.value)}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="field-label">
                    <span>Difficulty</span>
                    <div
                      className="time-options"
                      role="group"
                      aria-label="Hand difficulty"
                      data-testid="difficulty-options"
                    >
                      {[
                        { label: 'All', value: 'all' },
                        { label: 'Easy', value: 'easy' },
                        { label: 'Medium', value: 'medium' },
                        { label: 'Hard', value: 'hard' },
                        { label: 'Expert', value: 'expert' }
                      ].map((opt) => (
                        <button
                          key={opt.value}
                          type="button"
                          className={`time-chip ${difficulty === opt.value ? 'active' : ''}`}
                          data-testid={`difficulty-${opt.value}`}
                          onClick={() => setDifficulty(opt.value)}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>
                  <button
                    type="submit"
                    className="btn btn-primary"
                    data-testid="create-room-btn"
                    disabled={!connected || busyAction || !createNickname.trim()}
                  >
                    Create Room
                  </button>
                  {!createNickname.trim() && (
                    <p className="helper-note">
                      Enter a nickname to create a new room.
                    </p>
                  )}
                </form>
              </section>
            </div>
          </>
        )}

        {room && room.phase === 'lobby' && (
          <section className="panel form-stack" data-testid="lobby-view">
            <div className="lobby-header">
              <div>
                <div className="helper-note">Room Code</div>
                <div className="room-code-badge" data-testid="room-code-display">
                  {room.roomCode}
                </div>
              </div>
              <div className="lobby-actions">
                <button
                  type="button"
                  className="btn btn-secondary btn-small"
                  data-testid="copy-invite-btn"
                  onClick={handleCopyInvite}
                >
                  {copiedLink ? 'Copied!' : 'Copy Invite Link'}
                </button>
                <button
                  type="button"
                  className="btn btn-danger btn-small"
                  data-testid="leave-room-btn"
                  onClick={handleLeaveRoom}
                >
                  Leave Room
                </button>
              </div>
            </div>

            <div className="helper-note" data-testid="invite-link-text">
              Share link: <code>{inviteLink}</code>
            </div>

            <div>
              <h3>
                Players ({room.players.length}/{room.maxPlayers})
              </h3>
              <ul className="player-list" data-testid="lobby-player-list">
                {room.players.map((p) => (
                  <li key={p.id} className="player-row">
                    <span className="player-name">
                      <span>{p.nickname}</span>
                      {p.id === me?.id && (
                        <span className="pill pill-you">You</span>
                      )}
                      {p.isHost && (
                        <span className="pill pill-host">Host</span>
                      )}
                      {!p.connected && (
                        <span className="pill pill-offline">Reconnecting</span>
                      )}
                    </span>
                    <span className="helper-note">Ready</span>
                  </li>
                ))}
              </ul>
            </div>

            <div className="alert alert-info">
              {room.totalRounds} rounds ×{' '}
              {hasTimeLimit ? `${maxRoundSec}s` : 'No time limit'} • Difficulty:{' '}
              <strong style={{ textTransform: 'capitalize' }}>
                {room.difficulty || 'all'}
              </strong>
              . Ace = 1, Jack = 11, Queen = 12, King = 13. First correct
              expression wins 1 point and ends the round.
            </div>

            <button
              type="button"
              className="btn btn-primary"
              data-testid="start-game-btn"
              onClick={handleStartGame}
              disabled={
                !isHost || room.players.length < room.minPlayersToStart
              }
            >
              Start Game
            </button>

            {!isHost && (
              <p className="helper-note" data-testid="start-disabled-reason">
                Waiting for host ({hostPlayer?.nickname ?? 'Host'}) to start the
                game.
              </p>
            )}
            {isHost && room.players.length < room.minPlayersToStart && (
              <p className="helper-note" data-testid="start-disabled-reason">
                Need at least {room.minPlayersToStart} players to start (invite a
                friend with the link above).
              </p>
            )}
          </section>
        )}

        {room && (room.phase === 'playing' || room.phase === 'round_over') && (
          <>
            <div className="panel topbar">
              <div className="topbar-left">
                <span className="round-badge" data-testid="round-indicator">
                  Round {room.roundNumber} of {room.totalRounds}
                </span>
                <span className="pill pill-you" style={{ textTransform: 'capitalize' }}>
                  {room.difficulty || 'all'}
                </span>
                <span className="helper-note">Room {room.roomCode}</span>
                <button
                  type="button"
                  className="btn btn-secondary btn-small"
                  data-testid="copy-invite-btn"
                  onClick={handleCopyInvite}
                >
                  {copiedLink ? 'Copied!' : 'Copy Invite Link'}
                </button>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <div
                  className={`timer-pill ${
                    !hasTimeLimit
                      ? ''
                      : remainingSec <= 5
                        ? 'danger'
                        : remainingSec <= 15
                          ? 'warning'
                          : ''
                  }`}
                  data-testid="round-timer"
                >
                  {!hasTimeLimit
                    ? 'No Limit'
                    : room.phase === 'round_over'
                      ? '0s'
                      : `${remainingSec}s`}
                </div>
                <button
                  type="button"
                  className="btn btn-danger btn-small"
                  data-testid="leave-room-btn"
                  onClick={handleLeaveRoom}
                >
                  Leave
                </button>
              </div>
            </div>

            <div className="scoreboard-strip" data-testid="scoreboard">
              {room.players.map((p) => (
                <div
                  key={p.id}
                  className={`score-chip ${p.id === me?.id ? 'is-self' : ''}`}
                  data-testid={`score-player-${p.nickname}`}
                >
                  <span className="score-chip-name">
                    <span>{p.nickname}</span>
                    {p.isHost && <span className="pill pill-host">Host</span>}
                    {!p.connected && (
                      <span className="pill pill-offline">Off</span>
                    )}
                  </span>
                  <span className="score-chip-pts">{p.score} pts</span>
                </div>
              ))}
            </div>

            <section className="felt-table" aria-label="24 Rush card table">
              {room.phase === 'round_over' && room.roundResult && (
                <div
                  className={`round-banner ${
                    room.roundResult.outcome === 'won'
                      ? 'alert-success'
                      : 'alert-info'
                  }`}
                  data-testid="round-result-banner"
                >
                  {room.roundResult.outcome === 'won' ? (
                    <>
                      <strong>
                        {room.roundResult.winnerNickname} won Round{' '}
                        {room.roundNumber}! (+1 pt)
                      </strong>
                      <span>
                        Solution:{' '}
                        <code>{room.roundResult.winningExpression} = 24</code>
                      </span>
                    </>
                  ) : (
                    <>
                      <strong>Time&apos;s up! No one solved Round {room.roundNumber}.</strong>
                      <span>
                        Valid solution:{' '}
                        <code>{room.roundResult.revealedSolution} = 24</code>
                      </span>
                    </>
                  )}
                  <span className="helper-note">
                    {room.roundNumber >= room.totalRounds
                      ? `Showing final results in ${nextRoundSec}s…`
                      : `Next round in ${nextRoundSec}s…`}
                  </span>
                </div>
              )}

              <div className="cards-grid" data-testid="cards-grid">
                {room.currentRound?.cards.map((card) => {
                  const isUsed = usedCardIds.has(card.id);
                  const disabled = !isPlaying || isUsed;
                  return (
                    <button
                      key={card.id}
                      type="button"
                      className={`playing-card ${card.color} ${isUsed ? 'used' : ''}`}
                      data-testid={`card-${card.id}`}
                      data-card-value={card.value}
                      data-used={isUsed ? 'true' : 'false'}
                      disabled={disabled}
                      onClick={() => handleTapCard(card)}
                      aria-label={`${card.rank} of ${card.suit}, value ${card.value}${isUsed ? ', used' : ''}`}
                      title={
                        isUsed
                          ? 'Card already used (tap Undo or Clear to restore)'
                          : !isPlaying
                            ? 'Round ended'
                            : `Use ${card.rank} (${card.value})`
                      }
                    >
                      <div className="card-top-row">
                        <span>{card.rank}</span>
                        <span>{card.symbol}</span>
                      </div>

                      <div className="card-center">
                        <span
                          className="card-center-rank"
                          data-testid={
                            card.isFaceCard ? `face-value-${card.id}` : undefined
                          }
                        >
                          {card.value}
                        </span>
                      </div>

                      <div className="card-bottom-row">
                        <span>{card.symbol}</span>
                      </div>

                      {isUsed && (
                        <div className="used-stamp">
                          <span>USED</span>
                        </div>
                      )}
                    </button>
                  );
                })}
              </div>

              <div
                className={`expression-box ${isPlaying ? 'is-editable' : ''}`}
                data-testid="expression-display"
                onClick={(e) => {
                  if (!isPlaying) return;
                  if (tokens.length === 0) {
                    setCursorIndex(0);
                    return;
                  }
                  const firstTokEl = e.currentTarget.querySelector(
                    '[data-token-index="0"]'
                  );
                  if (
                    firstTokEl &&
                    e.clientX < firstTokEl.getBoundingClientRect().left
                  ) {
                    setCursorIndex(0);
                  } else {
                    setCursorIndex(tokens.length);
                  }
                }}
              >
                {tokens.length > 0 ? (
                  <span className="expression-text">
                    {tokens.map((tok, idx) => {
                      const text =
                        tok.type === 'op'
                          ? ` ${tok.value} `
                          : tok.type === 'card'
                            ? String(tok.numericValue)
                            : tok.value;
                      return (
                        <React.Fragment
                          key={`${idx}-${tok.type}-${tok.cardId || tok.value}`}
                        >
                          {isPlaying && safeCursorIndex === idx && (
                            <span
                              className="expression-cursor"
                              aria-hidden="true"
                            />
                          )}
                          <span
                            className="expression-token"
                            data-token-index={idx}
                            onClick={(e) => {
                              if (!isPlaying) return;
                              e.stopPropagation();
                              const rect =
                                e.currentTarget.getBoundingClientRect();
                              const clickAfter =
                                e.clientX >= rect.left + rect.width / 2;
                              setCursorIndex(clickAfter ? idx + 1 : idx);
                            }}
                          >
                            {text}
                          </span>
                        </React.Fragment>
                      );
                    })}
                    {isPlaying && safeCursorIndex === tokens.length && (
                      <span
                        className="expression-cursor"
                        aria-hidden="true"
                      />
                    )}
                  </span>
                ) : (
                  <span className="expression-placeholder">
                    {isPlaying && (
                      <span
                        className="expression-cursor"
                        aria-hidden="true"
                      />
                    )}
                    Tap cards and operators to build 24…
                  </span>
                )}
              </div>

              {privateFeedback && (
                <div
                  className="alert alert-error"
                  role="alert"
                  data-testid="private-feedback"
                >
                  {privateFeedback}
                </div>
              )}

              {isPlaying && (
                <p className="helper-note" data-testid="builder-hint">
                  {builderHint}
                </p>
              )}

              <div className="keypad" aria-label="Operators and parentheses">
                {['+', '-', '*', '/'].map((op) => (
                  <button
                    key={op}
                    type="button"
                    className="key-btn"
                    data-testid={`op-${op}`}
                    disabled={!canTapOperator}
                    title={canTapOperator ? `Insert ${op}` : 'Round ended'}
                    onClick={() => handleTapOp(op)}
                  >
                    {op === '*' ? '×' : op === '/' ? '÷' : op}
                  </button>
                ))}
                <button
                  type="button"
                  className="key-btn"
                  data-testid="op-("
                  disabled={!canTapOpenParen}
                  title={canTapOpenParen ? 'Insert (' : 'Round ended'}
                  onClick={() => handleTapParen('(')}
                >
                  (
                </button>
                <button
                  type="button"
                  className="key-btn"
                  data-testid="op-)"
                  disabled={!canTapCloseParen}
                  title={canTapCloseParen ? 'Insert )' : 'Round ended'}
                  onClick={() => handleTapParen(')')}
                >
                  )
                </button>
              </div>

              <div className="action-row">
                <button
                  type="button"
                  className="btn btn-secondary"
                  data-testid="undo-btn"
                  disabled={!canUndo}
                  title={
                    canUndo ? 'Remove item before cursor' : 'Nothing before cursor'
                  }
                  onClick={handleUndo}
                >
                  Undo
                </button>
                <button
                  type="button"
                  className="btn btn-secondary"
                  data-testid="clear-btn"
                  disabled={!canClear}
                  title={canClear ? 'Reset expression and hand' : 'Expression is empty'}
                  onClick={handleClear}
                >
                  Clear
                </button>
                <button
                  type="button"
                  className="btn btn-primary"
                  data-testid="submit-btn"
                  disabled={!canSubmit}
                  title={canSubmit ? 'Submit expression' : builderHint}
                  onClick={handleSubmit}
                >
                  {submitting ? 'Checking…' : 'Submit = 24'}
                </button>
              </div>
            </section>
          </>
        )}

        {room && room.phase === 'match_over' && room.matchResult && (
          <section className="panel form-stack" data-testid="match-over-view">
            <h2 data-testid="match-winner-heading">
              {room.matchResult.isTie
                ? `It's a Tie! (${room.matchResult.winners
                    .map((w) => w.nickname)
                    .join(' & ')})`
                : `Winner: ${room.matchResult.winners[0]?.nickname}!`}
            </h2>

            {room.roundResult && (
              <div className="alert alert-info">
                Round {room.totalRounds}{' '}
                {room.roundResult.outcome === 'won'
                  ? `won by ${room.roundResult.winnerNickname} with ${room.roundResult.winningExpression} = 24`
                  : `timed out — sample solution: ${room.roundResult.revealedSolution} = 24`}
              </div>
            )}

            <div>
              <h3>Final Scoreboard</h3>
              <ul className="standings-list" data-testid="final-standings">
                {room.matchResult.standings.map((p, idx) => {
                  const isTop = p.score === room.matchResult.topScore;
                  return (
                    <li
                      key={p.id}
                      className={`standing-row ${isTop ? 'winner' : ''}`}
                    >
                      <span className="player-name">
                        <span>#{idx + 1}</span>
                        <span>{p.nickname}</span>
                        {p.id === me?.id && (
                          <span className="pill pill-you">You</span>
                        )}
                        {p.isHost && (
                          <span className="pill pill-host">Host</span>
                        )}
                      </span>
                      <strong>{p.score} pts</strong>
                    </li>
                  );
                })}
              </ul>
            </div>

            <div className="lobby-actions">
              <button
                type="button"
                className="btn btn-primary"
                data-testid="play-again-btn"
                disabled={!isHost}
                onClick={handlePlayAgain}
                style={{ flex: 1 }}
              >
                Play Again
              </button>
              <button
                type="button"
                className="btn btn-danger"
                data-testid="leave-room-btn"
                onClick={handleLeaveRoom}
              >
                Leave Room
              </button>
            </div>

            {!isHost && (
              <p className="helper-note" data-testid="play-again-disabled-reason">
                Only the host ({hostPlayer?.nickname ?? 'Host'}) can start Play
                Again.
              </p>
            )}
          </section>
        )}
      </div>
    </div>
  );
}
