import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { io } from 'socket.io-client';
import {
  DEFAULT_ACHIEVEMENTS,
  DIFFICULTY_KEYS,
  TABLE_THEMES,
  applyMatchComplete,
  applyRoundWin,
  applyWrongAttempt,
  getLevelInfo,
  isThemeUnlocked,
  loadLocalStats,
  mergeStats,
  saveLocalStats
} from './progression.js';

const SESSION_KEY = '24rush.session.v1';
const THEME_KEY = '24rush.theme.v1';
const REACTION_EMOJIS = ['👏', '🤯', '🔥', '😅'];
const TIME_OPTIONS = [
  { label: '30s', value: 30000 },
  { label: '60s', value: 60000 },
  { label: '90s', value: 90000 },
  { label: '120s', value: 120000 },
  { label: 'No Limit', value: null }
];
const DIFFICULTY_OPTIONS = [
  { label: 'All', value: 'all' },
  { label: 'Easy', value: 'easy' },
  { label: 'Medium', value: 'medium' },
  { label: 'Hard', value: 'hard' },
  { label: 'Expert', value: 'expert' }
];
const TARGET_PRESETS = [24, 12, 36];

function loadSavedTheme() {
  try {
    const saved = window.localStorage.getItem(THEME_KEY);
    return TABLE_THEMES.some((t) => t.id === saved) ? saved : 'paper';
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

function validateExpressionTokens(tokens, targetNumber = 24) {
  if (tokens.length === 0) {
    return {
      valid: false,
      hint: `Tap cards and operators to build ${targetNumber}.`
    };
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

function clampTargetNumber(val) {
  const n = Math.floor(Number(val));
  if (!Number.isFinite(n) || n < 1) return 1;
  if (n > 100) return 100;
  return n;
}

function mapKeyToCardValue(key) {
  if (key === '0') return 10;
  if (key >= '1' && key <= '9') return Number(key);
  const lower = key.toLowerCase();
  if (lower === 'a') return 1;
  if (lower === 'j') return 11;
  if (lower === 'q') return 12;
  if (lower === 'k') return 13;
  return null;
}

function TargetModeSelector({
  targetMode,
  targetNumber,
  onChange,
  disabled = false,
  testIdPrefix = 'target'
}) {
  const isCustom =
    targetMode === 'fixed' && !TARGET_PRESETS.includes(Number(targetNumber));

  return (
    <div className="target-selector">
      <div
        className="time-options"
        role="group"
        aria-label="Target number mode"
        data-testid={`${testIdPrefix}-options`}
      >
        {TARGET_PRESETS.map((num) => (
          <button
            key={num}
            type="button"
            disabled={disabled}
            className={`time-chip ${
              targetMode === 'fixed' && Number(targetNumber) === num ? 'active' : ''
            }`}
            data-testid={`${testIdPrefix}-${num}`}
            onClick={() => onChange({ targetMode: 'fixed', targetNumber: num })}
          >
            {num === 24 ? '24 (Classic)' : String(num)}
          </button>
        ))}
        <button
          type="button"
          disabled={disabled}
          className={`time-chip ${isCustom ? 'active' : ''}`}
          data-testid={`${testIdPrefix}-custom`}
          onClick={() =>
            onChange({
              targetMode: 'fixed',
              targetNumber: isCustom ? clampTargetNumber(targetNumber) : 18
            })
          }
        >
          Custom
        </button>
        <button
          type="button"
          disabled={disabled}
          className={`time-chip ${targetMode === 'random' ? 'active' : ''}`}
          data-testid={`${testIdPrefix}-random`}
          onClick={() =>
            onChange({ targetMode: 'random', targetNumber: targetNumber || 24 })
          }
        >
          Random
        </button>
      </div>
      {isCustom && (
        <div className="custom-target-row">
          <label className="helper-note" htmlFor={`${testIdPrefix}-custom-input`}>
            Custom target (1–100):
          </label>
          <input
            id={`${testIdPrefix}-custom-input`}
            type="number"
            min={1}
            max={100}
            disabled={disabled}
            className="text-input custom-target-input"
            data-testid={`${testIdPrefix}-custom-input`}
            value={targetNumber}
            onChange={(e) => {
              const raw = e.target.value;
              if (raw === '') {
                onChange({ targetMode: 'fixed', targetNumber: '' });
                return;
              }
              onChange({
                targetMode: 'fixed',
                targetNumber: clampTargetNumber(raw)
              });
            }}
            onBlur={() => {
              if (!targetNumber || targetNumber < 1) {
                onChange({ targetMode: 'fixed', targetNumber: 24 });
              }
            }}
          />
        </div>
      )}
    </div>
  );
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
  const [targetMode, setTargetMode] = useState('fixed');
  const [targetNumber, setTargetNumber] = useState(24);
  const [joinNickname, setJoinNickname] = useState('');
  const [joinRoomCode, setJoinRoomCode] = useState(() => getRoomCodeFromUrl());
  const [inviteStatus, setInviteStatus] = useState(null);
  const [lobbyError, setLobbyError] = useState('');
  const [busyAction, setBusyAction] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);

  // Rematch settings (host-editable on match_over)
  const [rematchDifficulty, setRematchDifficulty] = useState('all');
  const [rematchDurationMs, setRematchDurationMs] = useState(60000);
  const [rematchTargetMode, setRematchTargetMode] = useState('fixed');
  const [rematchTargetNumber, setRematchTargetNumber] = useState(24);

  // Reactions
  const [reactions, setReactions] = useState([]);

  // Leaderboard & Daily Challenge modals
  const [leaderboardOpen, setLeaderboardOpen] = useState(false);
  const [leaderboardTab, setLeaderboardTab] = useState('xp');
  const [leaderboardLoading, setLeaderboardLoading] = useState(false);

  // Friends & live invites
  const [showFriends, setShowFriends] = useState(false);
  const [friendsState, setFriendsState] = useState(null);
  const [friendQuery, setFriendQuery] = useState('');
  const [friendMsg, setFriendMsg] = useState(null);
  const [copiedFriendCode, setCopiedFriendCode] = useState(false);
  const [incomingInvite, setIncomingInvite] = useState(null);
  const [invitedSubMap, setInvitedSubMap] = useState({});
  const [leaderboardData, setLeaderboardData] = useState(null);
  const [leaderboardError, setLeaderboardError] = useState('');

  const [dailyOpen, setDailyOpen] = useState(false);
  const [dailyLoading, setDailyLoading] = useState(false);
  const [dailyError, setDailyError] = useState('');
  const [dailyData, setDailyData] = useState(null);
  const [dailyTokens, setDailyTokens] = useState([]);
  const [dailyCursorIndex, setDailyCursorIndex] = useState(0);
  const [dailyFeedback, setDailyFeedback] = useState(null);
  const [dailySubmitting, setDailySubmitting] = useState(false);
  const [dailyStartedAt, setDailyStartedAt] = useState(null);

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
        fetch('/api/friends')
          .then((r) => r.json())
          .then((fData) => {
            if (!cancelled && fData?.ok) {
              setFriendsState(fData);
            }
          })
          .catch(() => {});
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
              // Reconnect socket so the new session cookie is sent in handshake
              if (socketRef.current) {
                socketRef.current.disconnect();
                socketRef.current.connect();
              }
              fetch('/api/friends')
                .then((r) => r.json())
                .then((fData) => {
                  if (fData?.ok) setFriendsState(fData);
                })
                .catch(() => {});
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

    socket.on('room_reaction', (reaction) => {
      if (!reaction) return;
      const item = {
        ...reaction,
        id: reaction.id || `${Date.now()}-${Math.random()}`
      };
      setReactions((prev) => [...prev.slice(-4), item]);
      window.setTimeout(() => {
        setReactions((prev) => prev.filter((r) => r.id !== item.id));
      }, 3200);
    });

    socket.on('friends_state', (nextFriends) => {
      if (nextFriends) {
        setFriendsState(nextFriends);
      }
    });

    socket.on('room_invite', (invite) => {
      if (invite?.roomCode) {
        setIncomingInvite(invite);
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
      if (room?.phase === 'match_over') {
        setRematchDifficulty(room.difficulty || 'all');
        setRematchDurationMs(
          room.roundDurationMs === undefined ? 60000 : room.roundDurationMs
        );
        setRematchTargetMode(room.targetMode || 'fixed');
        setRematchTargetNumber(room.targetNumber || 24);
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
        const roundDiff =
          room.roundResult.difficulty ||
          room.currentRound?.difficulty ||
          room.difficulty;
        setStats((prev) => {
          const { nextStats, newlyUnlocked, xpGained } = applyRoundWin(prev, {
            solveTimeMs: room.roundResult.solveTimeMs,
            expression: room.roundResult.winningExpression,
            difficulty: roundDiff,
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
    setFriendsState(null);
    setIncomingInvite(null);
    if (socketRef.current) {
      socketRef.current.disconnect();
      socketRef.current.connect();
    }
  };

  const levelInfo = useMemo(() => getLevelInfo(stats.xp), [stats.xp]);
  const effectiveTheme = isThemeUnlocked(theme, levelInfo.level) ? theme : 'paper';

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
  const activeTarget =
    room?.currentRound?.targetNumber ?? room?.targetNumber ?? 24;
  const safeCursorIndex = Math.max(0, Math.min(cursorIndex, tokens.length));
  const syntaxCheck = useMemo(
    () => validateExpressionTokens(tokens, activeTarget),
    [tokens, activeTarget]
  );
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
      return `Tap cards and operators to build ${activeTarget}, or click inside the box to edit.`;
    }
    if (!syntaxCheck.valid) {
      return syntaxCheck.hint;
    }
    if (usedCount === 4) {
      return 'All 4 cards used — tap Submit to check your answer.';
    }
    return `Use all 4 cards (${usedCount}/4 used).`;
  }, [isPlaying, tokens.length, syntaxCheck, usedCount, activeTarget]);

  const handleSendFriendRequest = async (e) => {
    e.preventDefault();
    const q = friendQuery.trim();
    if (!q) return;
    setFriendMsg(null);
    try {
      const res = await fetch('/api/friends/request', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query: q })
      });
      const data = await res.json();
      if (!data?.ok) {
        setFriendMsg({ ok: false, text: data?.error || 'Could not send request' });
        return;
      }
      setFriendsState(data);
      setFriendQuery('');
      setFriendMsg({
        ok: true,
        text: data.autoAccepted
          ? 'Friend added!'
          : `Friend request sent to ${data.targetName}!`
      });
    } catch {
      setFriendMsg({ ok: false, text: 'Network error sending friend request' });
    }
  };

  const handleRespondFriend = async (fromSub, accept) => {
    try {
      const res = await fetch('/api/friends/respond', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fromSub, accept })
      });
      const data = await res.json();
      if (data?.ok) {
        setFriendsState(data);
      }
    } catch {
      // Ignore transient error
    }
  };

  const handleRemoveFriend = async (friendSub) => {
    try {
      const res = await fetch(`/api/friends/${encodeURIComponent(friendSub)}`, {
        method: 'DELETE'
      });
      const data = await res.json();
      if (data?.ok) {
        setFriendsState(data);
      }
    } catch {
      // Ignore transient error
    }
  };

  const handleJoinTargetRoom = (code) => {
    if (!socketRef.current || !code) return;
    const nick =
      (me?.nickname || createNickname || joinNickname || googleUser?.name || '').trim() ||
      'Player';
    setBusyAction(true);
    setLobbyError('');
    socketRef.current.emit(
      'join_room',
      { roomCode: code, nickname: nick },
      (res) => {
        setBusyAction(false);
        if (!res?.ok) {
          setLobbyError(res?.error || `Could not join room ${code}`);
          return;
        }
        saveSession({
          roomCode: res.roomCode,
          playerToken: res.playerToken,
          nickname: nick
        });
        const now = Date.now();
        setNowMs(now);
        setPlayerId(res.playerId);
        setRoom(res.state);
        setClockOffsetMs(res.state.serverTime - now);
        setIncomingInvite(null);
        setShowFriends(false);
      }
    );
  };

  const handleInviteFriend = (toSub) => {
    if (!socketRef.current || !room?.roomCode) return;
    socketRef.current.emit(
      'invite_friend',
      { toSub, roomCode: room.roomCode },
      (res) => {
        if (res?.ok) {
          setInvitedSubMap((prev) => ({ ...prev, [toSub]: 'sent' }));
          window.setTimeout(() => {
            setInvitedSubMap((prev) => {
              const copy = { ...prev };
              delete copy[toSub];
              return copy;
            });
          }, 2500);
        } else {
          setFriendMsg({ ok: false, text: res?.error || 'Could not invite friend' });
        }
      }
    );
  };

  const handleCopyFriendCode = async () => {
    const code = friendsState?.friendCode || googleUser?.friendCode;
    if (!code) return;
    try {
      await navigator.clipboard.writeText(code);
      setCopiedFriendCode(true);
      window.setTimeout(() => setCopiedFriendCode(false), 2000);
    } catch {
      // Ignore clipboard fallback
    }
  };

  const handleCreateRoom = (e) => {
    e.preventDefault();
    if (!socketRef.current || !createNickname.trim() || busyAction) return;
    setBusyAction(true);
    setLobbyError('');
    socketRef.current.emit(
      'create_room',
      {
        nickname: createNickname.trim(),
        roundDurationMs,
        difficulty,
        targetMode,
        targetNumber: clampTargetNumber(targetNumber)
      },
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

  const handleUpdateRoomSettings = (patch) => {
    if (!socketRef.current || !isHost || !room) return;
    setLobbyError('');
    const nextSettings = {
      difficulty: patch.difficulty ?? room.difficulty ?? 'all',
      roundDurationMs:
        patch.roundDurationMs !== undefined
          ? patch.roundDurationMs
          : room.roundDurationMs,
      targetMode: patch.targetMode ?? room.targetMode ?? 'fixed',
      targetNumber: clampTargetNumber(
        patch.targetNumber ?? room.targetNumber ?? 24
      )
    };
    socketRef.current.emit('update_room_settings', nextSettings, (res) => {
      if (res && !res.ok) {
        setLobbyError(res.error || 'Could not update room settings');
      }
    });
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
    socketRef.current.emit(
      'play_again',
      {
        difficulty: rematchDifficulty,
        roundDurationMs: rematchDurationMs,
        targetMode: rematchTargetMode,
        targetNumber: clampTargetNumber(rematchTargetNumber)
      },
      (res) => {
        if (!res?.ok) {
          setLobbyError(res?.error || 'Could not start rematch');
        }
      }
    );
  };

  const handleVoteSkip = () => {
    if (!socketRef.current || !isPlaying || me?.votedSkip) return;
    socketRef.current.emit('vote_skip', {}, (res) => {
      if (res && !res.ok) {
        setPrivateFeedback(res.error || 'Could not vote to skip');
      }
    });
  };

  const handleSendReaction = (emoji) => {
    if (!socketRef.current || !room) return;
    socketRef.current.emit('send_reaction', { emoji });
  };

  const fetchLeaderboard = useCallback(() => {
    setLeaderboardLoading(true);
    setLeaderboardError('');
    fetch('/api/leaderboard')
      .then((r) => r.json())
      .then((data) => {
        if (data?.ok === false) {
          setLeaderboardError(data.error || 'Failed to load leaderboard');
        } else {
          setLeaderboardData(data);
        }
      })
      .catch(() => {
        setLeaderboardError('Could not load leaderboard.');
      })
      .finally(() => setLeaderboardLoading(false));
  }, []);

  const handleOpenLeaderboard = () => {
    setLeaderboardOpen(true);
    setDailyOpen(false);
    fetchLeaderboard();
  };

  const fetchDailyChallenge = useCallback(() => {
    setDailyLoading(true);
    setDailyError('');
    setDailyFeedback(null);
    fetch('/api/daily')
      .then((r) => r.json())
      .then((data) => {
        if (!data || data.ok === false) {
          setDailyError(data?.error || 'Failed to load daily challenge.');
        } else {
          setDailyData(data);
          setDailyTokens([]);
          setDailyCursorIndex(0);
          setDailyStartedAt(Date.now());
        }
      })
      .catch(() => {
        setDailyError('Could not load daily challenge.');
      })
      .finally(() => setDailyLoading(false));
  }, []);

  const handleOpenDaily = () => {
    setDailyOpen(true);
    setLeaderboardOpen(false);
    fetchDailyChallenge();
  };

  const dailyUsedCardIds = useMemo(() => {
    const set = new Set();
    for (const tok of dailyTokens) {
      if (tok.type === 'card') set.add(tok.cardId);
    }
    return set;
  }, [dailyTokens]);

  const dailyTarget = dailyData?.targetNumber ?? 24;
  const dailySyntaxCheck = useMemo(
    () => validateExpressionTokens(dailyTokens, dailyTarget),
    [dailyTokens, dailyTarget]
  );
  const dailyCanPlay = Boolean(
    dailyOpen && dailyData && !dailyData.alreadySolved && !dailyLoading
  );
  const dailyCanSubmit =
    dailyCanPlay &&
    !dailySubmitting &&
    dailyUsedCardIds.size === 4 &&
    dailySyntaxCheck.valid;

  const insertDailyToken = useCallback(
    (newToken) => {
      setDailyFeedback(null);
      setDailyTokens((prev) => {
        const idx = Math.max(0, Math.min(dailyCursorIndex, prev.length));
        return [...prev.slice(0, idx), newToken, ...prev.slice(idx)];
      });
      setDailyCursorIndex((prev) => prev + 1);
    },
    [dailyCursorIndex]
  );

  const handleDailyTapCard = useCallback(
    (card) => {
      if (!dailyCanPlay || dailyUsedCardIds.has(card.id)) return;
      insertDailyToken({
        type: 'card',
        cardId: card.id,
        label: `${card.rank}${card.symbol}`,
        numericValue: card.value
      });
    },
    [dailyCanPlay, dailyUsedCardIds, insertDailyToken]
  );

  const handleDailyUndo = useCallback(() => {
    if (!dailyCanPlay || dailyCursorIndex <= 0) return;
    setDailyFeedback(null);
    setDailyTokens((prev) => {
      const idx = Math.max(0, Math.min(dailyCursorIndex, prev.length));
      if (idx === 0) return prev;
      return [...prev.slice(0, idx - 1), ...prev.slice(idx)];
    });
    setDailyCursorIndex((prev) => Math.max(0, prev - 1));
  }, [dailyCanPlay, dailyCursorIndex]);

  const handleDailyClear = useCallback(() => {
    if (!dailyCanPlay || dailyTokens.length === 0) return;
    setDailyFeedback(null);
    setDailyTokens([]);
    setDailyCursorIndex(0);
  }, [dailyCanPlay, dailyTokens.length]);

  const handleDailySubmit = useCallback(() => {
    if (!dailyCanSubmit) return;
    const expression = formatTokens(dailyTokens);
    const usedCardIdsList = dailyTokens
      .filter((t) => t.type === 'card')
      .map((t) => t.cardId);
    const solveTimeMs = dailyStartedAt ? Math.max(100, Date.now() - dailyStartedAt) : undefined;

    setDailySubmitting(true);
    setDailyFeedback(null);
    fetch('/api/daily/submit', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        expression,
        usedCardIds: usedCardIdsList,
        solveTimeMs,
        nickname: googleUser?.name || createNickname || joinNickname || 'Guest'
      })
    })
      .then((r) => r.json())
      .then((res) => {
        if (!res?.ok || res?.valid === false) {
          setDailyFeedback(res?.error || 'Incorrect expression.');
          setStats((prev) => {
            const nextStats = applyWrongAttempt(prev, {
              difficulty: dailyData?.difficulty
            });
            saveLocalStats(nextStats);
            syncProfileIfSignedIn(nextStats);
            return nextStats;
          });
          return;
        }
        setDailyData((prev) => ({
          ...prev,
          alreadySolved: true,
          solution: res.solution || expression,
          sampleSolution: res.sampleSolution,
          alternateSolution: res.alternateSolution,
          solutionCount: res.solutionCount,
          solveTimeMs: res.solveTimeMs ?? solveTimeMs,
          leaderboard: res.leaderboard ?? prev?.leaderboard
        }));
      })
      .catch(() => {
        setDailyFeedback('Could not submit daily solution.');
      })
      .finally(() => setDailySubmitting(false));
  }, [
    dailyCanSubmit,
    dailyTokens,
    dailyStartedAt,
    dailyData?.difficulty,
    googleUser?.name,
    createNickname,
    joinNickname,
    syncProfileIfSignedIn
  ]);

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
          const roundDiff =
            room?.currentRound?.difficulty || room?.difficulty;
          setStats((prev) => {
            const nextStats = applyWrongAttempt(prev, {
              difficulty: roundDiff
            });
            saveLocalStats(nextStats);
            syncProfileIfSignedIn(nextStats);
            return nextStats;
          });
        }
      }
    );
  }, [canSubmit, tokens, room, syncProfileIfSignedIn]);

  // Full keyboard shortcuts during gameplay (and Daily Challenge)
  useEffect(() => {
    const activeDaily = dailyCanPlay;
    const activeGame = isPlaying && !dailyOpen && !leaderboardOpen;
    if (!activeDaily && !activeGame) return undefined;

    const onKeyDown = (e) => {
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement ||
        e.target instanceof HTMLSelectElement
      ) {
        return;
      }

      const cardVal = mapKeyToCardValue(e.key);
      if (cardVal !== null) {
        const cards = activeDaily
          ? dailyData?.cards || []
          : room?.currentRound?.cards || [];
        const usedSet = activeDaily ? dailyUsedCardIds : usedCardIds;
        const match = cards.find((c) => c.value === cardVal && !usedSet.has(c.id));
        if (match) {
          e.preventDefault();
          if (activeDaily) {
            handleDailyTapCard(match);
          } else {
            handleTapCard(match);
          }
        }
        return;
      }

      if (e.key === '+' || e.key === '-' || e.key === '*' || e.key === '/') {
        e.preventDefault();
        if (activeDaily) {
          insertDailyToken({ type: 'op', value: e.key });
        } else {
          handleTapOp(e.key);
        }
      } else if (e.key === '(' || e.key === ')') {
        e.preventDefault();
        if (activeDaily) {
          insertDailyToken({ type: 'paren', value: e.key });
        } else {
          handleTapParen(e.key);
        }
      } else if (e.key === 'Backspace') {
        e.preventDefault();
        if (activeDaily) {
          handleDailyUndo();
        } else {
          handleUndo();
        }
      } else if (e.key === 'Delete' && !activeDaily) {
        e.preventDefault();
        handleDeleteForward();
      } else if (e.key === 'ArrowLeft' && !activeDaily) {
        e.preventDefault();
        setCursorIndex((prev) => Math.max(0, Math.min(prev, tokens.length) - 1));
      } else if (e.key === 'ArrowRight' && !activeDaily) {
        e.preventDefault();
        setCursorIndex((prev) => Math.min(tokens.length, prev + 1));
      } else if (e.key === 'Home' && !activeDaily) {
        e.preventDefault();
        setCursorIndex(0);
      } else if (e.key === 'End' && !activeDaily) {
        e.preventDefault();
        setCursorIndex(tokens.length);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        if (activeDaily) {
          handleDailyClear();
        } else {
          handleClear();
        }
      } else if (e.key === 'Enter') {
        e.preventDefault();
        if (activeDaily) {
          handleDailySubmit();
        } else {
          handleSubmit();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    isPlaying,
    dailyOpen,
    dailyCanPlay,
    leaderboardOpen,
    dailyData?.cards,
    dailyUsedCardIds,
    room?.currentRound?.cards,
    usedCardIds,
    tokens.length,
    handleTapCard,
    handleTapOp,
    handleTapParen,
    handleUndo,
    handleDeleteForward,
    handleClear,
    handleSubmit,
    handleDailyTapCard,
    insertDailyToken,
    handleDailyUndo,
    handleDailyClear,
    handleDailySubmit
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

  const totalSubmissions = stats.totalSubmissions ?? 0;
  const validSubmissions = stats.validSubmissions ?? 0;
  const accuracyPct =
    totalSubmissions > 0
      ? Math.round((validSubmissions / totalSubmissions) * 100)
      : 0;
  const avgSolveSec =
    validSubmissions > 0 && (stats.totalSolveMs ?? 0) > 0
      ? (stats.totalSolveMs / validSubmissions / 1000).toFixed(1)
      : null;

  const leaderboardList = useMemo(() => {
    if (!leaderboardData) return [];
    if (Array.isArray(leaderboardData)) return leaderboardData;
    if (leaderboardTab === 'xp') {
      return (
        leaderboardData.xp ||
        leaderboardData.globalXp ||
        leaderboardData.byXp ||
        leaderboardData.leaderboard ||
        []
      );
    }
    if (leaderboardTab === 'fastest') {
      return leaderboardData.fastest || leaderboardData.byFastest || [];
    }
    if (leaderboardTab === 'winRate') {
      return leaderboardData.winRate || leaderboardData.byWinRate || [];
    }
    return leaderboardData.daily || leaderboardData.dailyLeaderboard || [];
  }, [leaderboardData, leaderboardTab]);

  return (
    <div className="app-shell" data-theme={effectiveTheme}>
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
            {TABLE_THEMES.map((t) => {
              const unlocked = isThemeUnlocked(t.id, levelInfo.level);
              return (
                <button
                  key={t.id}
                  type="button"
                  disabled={!unlocked}
                  className={`theme-btn ${effectiveTheme === t.id ? 'active' : ''} ${
                    !unlocked ? 'locked' : ''
                  }`}
                  data-testid={`theme-${t.id}-btn`}
                  title={
                    unlocked
                      ? t.label
                      : `Unlocks at Level ${t.unlockLevel}`
                  }
                  onClick={() => unlocked && handleThemeChange(t.id)}
                >
                  {t.label}
                  {!unlocked && (
                    <span className="theme-lock"> 🔒 Lv.{t.unlockLevel}</span>
                  )}
                </button>
              );
            })}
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
              data-testid="open-daily-btn"
              onClick={handleOpenDaily}
            >
              📅 Daily Challenge
            </button>
            <button
              type="button"
              className="btn btn-secondary btn-small"
              data-testid="open-leaderboard-btn"
              onClick={handleOpenLeaderboard}
            >
              🏆 Leaderboard
            </button>
            <button
              type="button"
              className="btn btn-secondary btn-small"
              data-testid="toggle-achievements-btn"
              onClick={() => setShowAchievements((v) => !v)}
            >
              🏅 {stats.unlockedAchievements.length}/{googleConfig.achievements.length} Achievements
            </button>
            <button
              type="button"
              className="btn btn-secondary btn-small"
              data-testid="toggle-friends-btn"
              onClick={() => setShowFriends((v) => !v)}
            >
              👥 Friends
              {friendsState?.incomingRequests?.length > 0 && (
                <span className="pill pill-host">
                  {friendsState.incomingRequests.length}
                </span>
              )}
              {!friendsState?.incomingRequests?.length &&
                friendsState?.friends?.some((f) => f.online) && (
                  <span className="pill pill-you">
                    {friendsState.friends.filter((f) => f.online).length} on
                  </span>
                )}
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

        {incomingInvite && (
          <div
            className="alert alert-info invite-toast"
            role="alert"
            data-testid="incoming-room-invite"
          >
            <div className="invite-toast-text">
              <strong>{incomingInvite.fromName}</strong> invited you to Room{' '}
              <code>{incomingInvite.roomCode}</code> ({incomingInvite.playerCount}/
              {incomingInvite.maxPlayers} players)
            </div>
            <div className="lobby-actions">
              <button
                type="button"
                className="btn btn-primary btn-small"
                data-testid="accept-room-invite-btn"
                onClick={() => handleJoinTargetRoom(incomingInvite.roomCode)}
              >
                Join {incomingInvite.roomCode}
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-small"
                data-testid="dismiss-room-invite-btn"
                onClick={() => setIncomingInvite(null)}
              >
                Dismiss
              </button>
            </div>
          </div>
        )}

        {showFriends && (
          <section
            className="panel form-stack"
            aria-label="Friends and invites"
            data-testid="friends-panel"
          >
            <div className="lobby-header">
              <h3>Friends</h3>
              {googleUser && (friendsState?.friendCode || googleUser.friendCode) && (
                <div className="friend-code-row">
                  <span className="helper-note">Your Friend Code:</span>
                  <code className="friend-code-pill" data-testid="my-friend-code">
                    {friendsState?.friendCode || googleUser.friendCode}
                  </code>
                  <button
                    type="button"
                    className="btn btn-secondary btn-small"
                    data-testid="copy-friend-code-btn"
                    onClick={handleCopyFriendCode}
                  >
                    {copiedFriendCode ? 'Copied!' : 'Copy'}
                  </button>
                </div>
              )}
            </div>

            {!googleUser ? (
              <div className="alert alert-info" data-testid="friends-signin-prompt">
                Sign in with Google above to get your Friend Code, add friends,
                see when they&apos;re online, and join or invite them in one click.
              </div>
            ) : (
              <>
                <form className="friend-add-form" onSubmit={handleSendFriendRequest}>
                  <input
                    className="text-input"
                    data-testid="friend-query-input"
                    type="text"
                    placeholder="Enter friend's code (e.g. AB12CD) or email"
                    value={friendQuery}
                    onChange={(e) => setFriendQuery(e.target.value)}
                  />
                  <button
                    type="submit"
                    className="btn btn-primary btn-small"
                    data-testid="send-friend-req-btn"
                    disabled={!friendQuery.trim()}
                  >
                    Add Friend
                  </button>
                </form>

                {friendMsg && (
                  <div
                    className={`alert ${friendMsg.ok ? 'alert-success' : 'alert-error'}`}
                    data-testid="friend-msg"
                  >
                    {friendMsg.text}
                  </div>
                )}

                {friendsState?.incomingRequests?.length > 0 && (
                  <div className="form-stack">
                    <div className="helper-note">
                      Incoming Friend Requests ({friendsState.incomingRequests.length})
                    </div>
                    <ul className="player-list" data-testid="incoming-friend-requests">
                      {friendsState.incomingRequests.map((req) => (
                        <li key={req.fromSub} className="player-row">
                          <span className="player-name">
                            {req.fromPicture && (
                              <img
                                src={req.fromPicture}
                                alt={req.fromName}
                                className="google-avatar"
                                referrerPolicy="no-referrer"
                              />
                            )}
                            <span>{req.fromName}</span>
                          </span>
                          <div className="lobby-actions">
                            <button
                              type="button"
                              className="btn btn-primary btn-small"
                              data-testid={`accept-friend-${req.fromSub}`}
                              onClick={() => handleRespondFriend(req.fromSub, true)}
                            >
                              Accept
                            </button>
                            <button
                              type="button"
                              className="btn btn-secondary btn-small"
                              onClick={() => handleRespondFriend(req.fromSub, false)}
                            >
                              Decline
                            </button>
                          </div>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                <div>
                  <div className="helper-note" style={{ marginBottom: 6 }}>
                    Your Friends ({friendsState?.friends?.length ?? 0})
                  </div>
                  {!friendsState?.friends?.length ? (
                    <p className="helper-note">
                      No friends yet. Share your Friend Code or enter a friend&apos;s
                      code/email above!
                    </p>
                  ) : (
                    <ul className="player-list" data-testid="friends-list">
                      {friendsState.friends.map((f) => {
                        const canJoinFriend =
                          f.activeRoom && f.activeRoom.roomCode !== room?.roomCode;
                        const canInviteFriend = Boolean(
                          room?.roomCode &&
                            f.online &&
                            f.activeRoom?.roomCode !== room.roomCode
                        );
                        return (
                          <li key={f.sub} className="player-row">
                            <span className="player-name">
                              {f.picture && (
                                <img
                                  src={f.picture}
                                  alt={f.name}
                                  className="google-avatar"
                                  referrerPolicy="no-referrer"
                                />
                              )}
                              <span>{f.name}</span>
                              <span className="pill pill-host">Lv.{f.level}</span>
                              <span
                                className={`pill ${f.online ? 'pill-you' : 'pill-offline'}`}
                              >
                                {f.online ? 'Online' : 'Offline'}
                              </span>
                              {f.activeRoom && (
                                <span className="helper-note">
                                  Room {f.activeRoom.roomCode} ({f.activeRoom.playerCount}/
                                  {f.activeRoom.maxPlayers})
                                </span>
                              )}
                            </span>
                            <div className="lobby-actions">
                              {canJoinFriend && (
                                <button
                                  type="button"
                                  className="btn btn-primary btn-small"
                                  data-testid={`join-friend-${f.sub}`}
                                  onClick={() =>
                                    handleJoinTargetRoom(f.activeRoom.roomCode)
                                  }
                                >
                                  Join
                                </button>
                              )}
                              {canInviteFriend && (
                                <button
                                  type="button"
                                  className="btn btn-secondary btn-small"
                                  data-testid={`invite-friend-${f.sub}`}
                                  onClick={() => handleInviteFriend(f.sub)}
                                >
                                  {invitedSubMap[f.sub] ? 'Invited!' : 'Invite'}
                                </button>
                              )}
                              <button
                                type="button"
                                className="btn btn-danger btn-small"
                                title="Remove friend"
                                onClick={() => handleRemoveFriend(f.sub)}
                              >
                                Remove
                              </button>
                            </div>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>
              </>
            )}
          </section>
        )}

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

            <div className="stats-summary-grid" data-testid="stats-breakdown">
              <div className="stat-box">
                <div className="stat-box-label">Accuracy</div>
                <div className="stat-box-value" data-testid="stat-accuracy">
                  {totalSubmissions > 0 ? `${accuracyPct}%` : '—'}
                </div>
                <div className="helper-note">
                  {validSubmissions}/{totalSubmissions} valid
                </div>
              </div>
              <div className="stat-box">
                <div className="stat-box-label">Avg Solve Time</div>
                <div className="stat-box-value" data-testid="stat-avg-solve">
                  {avgSolveSec ? `${avgSolveSec}s` : '—'}
                </div>
                <div className="helper-note">
                  Best: {stats.bestSolveMs ? `${(stats.bestSolveMs / 1000).toFixed(1)}s` : '—'}
                </div>
              </div>
              {DIFFICULTY_KEYS.map((diffKey) => {
                const entry = stats.difficultyStats?.[diffKey] || {
                  solved: 0,
                  attempts: 0
                };
                const rate =
                  entry.attempts > 0
                    ? Math.round((entry.solved / entry.attempts) * 100)
                    : 0;
                return (
                  <div
                    key={diffKey}
                    className="stat-box"
                    data-testid={`stat-diff-${diffKey}`}
                  >
                    <div
                      className="stat-box-label"
                      style={{ textTransform: 'capitalize' }}
                    >
                      {diffKey}
                    </div>
                    <div className="stat-box-value">
                      {entry.attempts > 0 ? `${rate}%` : '—'}
                    </div>
                    <div className="helper-note">
                      {entry.solved}/{entry.attempts} solved
                    </div>
                  </div>
                );
              })}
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

        {leaderboardOpen && (
          <section
            className="panel form-stack modal-panel"
            aria-label="Global Leaderboard"
            data-testid="leaderboard-panel"
          >
            <div className="lobby-header">
              <h3>🏆 Leaderboard</h3>
              <div className="lobby-actions">
                <button
                  type="button"
                  className="btn btn-secondary btn-small"
                  onClick={fetchLeaderboard}
                  disabled={leaderboardLoading}
                >
                  Refresh
                </button>
                <button
                  type="button"
                  className="btn btn-secondary btn-small"
                  data-testid="close-leaderboard-btn"
                  onClick={() => setLeaderboardOpen(false)}
                >
                  Close
                </button>
              </div>
            </div>

            <div className="time-options" role="tablist" aria-label="Leaderboard categories">
              {[
                { id: 'xp', label: 'Global XP' },
                { id: 'fastest', label: 'Fastest' },
                { id: 'winRate', label: 'Win Rate' },
                { id: 'daily', label: 'Daily Challenge' }
              ].map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={leaderboardTab === tab.id}
                  className={`time-chip ${leaderboardTab === tab.id ? 'active' : ''}`}
                  data-testid={`leaderboard-tab-${tab.id}`}
                  onClick={() => setLeaderboardTab(tab.id)}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            {leaderboardLoading && (
              <p className="helper-note">Loading leaderboard…</p>
            )}
            {leaderboardError && (
              <div className="alert alert-error">{leaderboardError}</div>
            )}
            {!leaderboardLoading && !leaderboardError && (
              leaderboardList.length === 0 ? (
                <p className="helper-note">No entries yet. Play a round to claim the top spot!</p>
              ) : (
                <ul className="standings-list" data-testid="leaderboard-list">
                  {leaderboardList.map((entry, idx) => (
                    <li
                      key={entry.id || entry.userId || `${entry.nickname || entry.name}-${idx}`}
                      className={`standing-row ${idx === 0 ? 'winner' : ''}`}
                    >
                      <span className="player-name">
                        <span>#{idx + 1}</span>
                        <span>{entry.nickname || entry.name || 'Player'}</span>
                        {entry.level && (
                          <span className="pill pill-you">Lv.{entry.level}</span>
                        )}
                      </span>
                      <strong>
                        {leaderboardTab === 'xp' && `${entry.xp ?? entry.score ?? 0} XP`}
                        {leaderboardTab === 'fastest' &&
                          (entry.bestSolveMs != null
                            ? `${(entry.bestSolveMs / 1000).toFixed(2)}s`
                            : '—')}
                        {leaderboardTab === 'winRate' &&
                          `${entry.winRate != null ? Math.round(entry.winRate) : 0}%`}
                        {leaderboardTab === 'daily' &&
                          (entry.solveTimeMs != null
                            ? `${(entry.solveTimeMs / 1000).toFixed(2)}s`
                            : `${entry.score ?? 0} pts`)}
                      </strong>
                    </li>
                  ))}
                </ul>
              )
            )}
          </section>
        )}

        {dailyOpen && (
          <section
            className="panel form-stack modal-panel"
            aria-label="Daily Challenge"
            data-testid="daily-challenge-panel"
          >
            <div className="lobby-header">
              <div>
                <h3>📅 Daily Challenge {dailyData?.dateKey ? `• ${dailyData.dateKey}` : ''}</h3>
                {dailyData && (
                  <span className="helper-note">
                    Target: <strong>{dailyTarget}</strong> • Difficulty:{' '}
                    <span style={{ textTransform: 'capitalize' }}>
                      {dailyData.difficulty || 'medium'}
                    </span>
                  </span>
                )}
              </div>
              <button
                type="button"
                className="btn btn-secondary btn-small"
                data-testid="close-daily-btn"
                onClick={() => setDailyOpen(false)}
              >
                Close
              </button>
            </div>

            {dailyLoading && <p className="helper-note">Loading today&apos;s puzzle…</p>}
            {dailyError && <div className="alert alert-error">{dailyError}</div>}

            {dailyData && !dailyLoading && (
              <div className="felt-table">
                <div className="target-banner" data-testid="daily-target-banner">
                  Target: <strong>{dailyTarget}</strong>
                </div>

                <div className="cards-grid" data-testid="daily-cards-grid">
                  {(dailyData.cards || []).map((card) => {
                    const isUsed = dailyUsedCardIds.has(card.id);
                    const disabled = !dailyCanPlay || isUsed;
                    return (
                      <button
                        key={card.id}
                        type="button"
                        className={`playing-card ${card.color} ${isUsed ? 'used' : ''}`}
                        data-testid={`daily-card-${card.id}`}
                        disabled={disabled}
                        onClick={() => handleDailyTapCard(card)}
                      >
                        <div className="card-top-row">
                          <span>{card.rank}</span>
                          <span>{card.symbol}</span>
                        </div>
                        <div className="card-center">
                          <span className="card-center-rank">{card.value}</span>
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

                {dailyData.alreadySolved ? (
                  <div className="alert alert-success" data-testid="daily-solved-banner">
                    <strong>Daily Challenge Solved!</strong>{' '}
                    {dailyData.solution && (
                      <span>
                        Solution: <code>{dailyData.solution} = {dailyTarget}</code>
                      </span>
                    )}
                    {typeof dailyData.solveTimeMs === 'number' && (
                      <span> ({(dailyData.solveTimeMs / 1000).toFixed(2)}s)</span>
                    )}
                  </div>
                ) : (
                  <>
                    <div className="expression-box" data-testid="daily-expression-display">
                      {dailyTokens.length > 0 ? (
                        <span className="expression-text">
                          {formatTokens(dailyTokens)}
                        </span>
                      ) : (
                        <span className="expression-placeholder">
                          Tap cards and operators (or use keyboard) to build {dailyTarget}…
                        </span>
                      )}
                    </div>

                    {dailyFeedback && (
                      <div className="alert alert-error" role="alert" data-testid="daily-feedback">
                        {dailyFeedback}
                      </div>
                    )}

                    <div className="keypad" aria-label="Daily challenge operators">
                      {['+', '-', '*', '/'].map((op) => (
                        <button
                          key={op}
                          type="button"
                          className="key-btn"
                          disabled={!dailyCanPlay}
                          onClick={() => insertDailyToken({ type: 'op', value: op })}
                        >
                          {op === '*' ? '×' : op === '/' ? '÷' : op}
                        </button>
                      ))}
                      <button
                        type="button"
                        className="key-btn"
                        disabled={!dailyCanPlay}
                        onClick={() => insertDailyToken({ type: 'paren', value: '(' })}
                      >
                        (
                      </button>
                      <button
                        type="button"
                        className="key-btn"
                        disabled={!dailyCanPlay}
                        onClick={() => insertDailyToken({ type: 'paren', value: ')' })}
                      >
                        )
                      </button>
                    </div>

                    <div className="action-row">
                      <button
                        type="button"
                        className="btn btn-secondary"
                        disabled={!dailyCanPlay || dailyCursorIndex <= 0}
                        onClick={handleDailyUndo}
                      >
                        Undo
                      </button>
                      <button
                        type="button"
                        className="btn btn-secondary"
                        disabled={!dailyCanPlay || dailyTokens.length === 0}
                        onClick={handleDailyClear}
                      >
                        Clear
                      </button>
                      <button
                        type="button"
                        className="btn btn-primary"
                        data-testid="daily-submit-btn"
                        disabled={!dailyCanSubmit}
                        onClick={handleDailySubmit}
                      >
                        {dailySubmitting ? 'Checking…' : `Submit = ${dailyTarget}`}
                      </button>
                    </div>
                  </>
                )}

                {Array.isArray(dailyData.leaderboard) &&
                  dailyData.leaderboard.length > 0 && (
                    <div className="form-stack">
                      <h4>Today&apos;s Fastest Solvers</h4>
                      <ul className="standings-list" data-testid="daily-leaderboard-list">
                        {dailyData.leaderboard.slice(0, 10).map((entry, idx) => (
                          <li
                            key={`${entry.nickname || entry.name}-${idx}`}
                            className={`standing-row ${idx === 0 ? 'winner' : ''}`}
                          >
                            <span className="player-name">
                              <span>#{idx + 1}</span>
                              <span>{entry.nickname || entry.name || 'Player'}</span>
                            </span>
                            <strong>
                              {typeof entry.solveTimeMs === 'number'
                                ? `${(entry.solveTimeMs / 1000).toFixed(2)}s`
                                : 'Solved'}
                            </strong>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
              </div>
            )}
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
                      {TIME_OPTIONS.map((opt) => (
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
                      {DIFFICULTY_OPTIONS.map((opt) => (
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
                  <div className="field-label">
                    <span>Target Number</span>
                    <TargetModeSelector
                      targetMode={targetMode}
                      targetNumber={targetNumber}
                      testIdPrefix="create-target"
                      onChange={({ targetMode: nextMode, targetNumber: nextNum }) => {
                        setTargetMode(nextMode);
                        setTargetNumber(nextNum);
                      }}
                    />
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

            {isHost && (
              <div className="host-settings-box form-stack" data-testid="lobby-host-settings">
                <h3>Room Settings</h3>
                <div className="field-label">
                  <span>Round Time Limit</span>
                  <div className="time-options">
                    {TIME_OPTIONS.map((opt) => (
                      <button
                        key={opt.label}
                        type="button"
                        className={`time-chip ${room.roundDurationMs === opt.value ? 'active' : ''}`}
                        onClick={() =>
                          handleUpdateRoomSettings({ roundDurationMs: opt.value })
                        }
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="field-label">
                  <span>Difficulty</span>
                  <div className="time-options">
                    {DIFFICULTY_OPTIONS.map((opt) => (
                      <button
                        key={opt.value}
                        type="button"
                        className={`time-chip ${(room.difficulty || 'all') === opt.value ? 'active' : ''}`}
                        onClick={() =>
                          handleUpdateRoomSettings({ difficulty: opt.value })
                        }
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="field-label">
                  <span>Target Number</span>
                  <TargetModeSelector
                    targetMode={room.targetMode || 'fixed'}
                    targetNumber={room.targetNumber ?? 24}
                    testIdPrefix="lobby-target"
                    onChange={({ targetMode: nextMode, targetNumber: nextNum }) =>
                      handleUpdateRoomSettings({
                        targetMode: nextMode,
                        targetNumber: nextNum === '' ? 24 : nextNum
                      })
                    }
                  />
                </div>
              </div>
            )}

            <div className="alert alert-info">
              {room.totalRounds} rounds ×{' '}
              {hasTimeLimit ? `${maxRoundSec}s` : 'No time limit'} • Difficulty:{' '}
              <strong style={{ textTransform: 'capitalize' }}>
                {room.difficulty || 'all'}
              </strong>{' '}
              • Target:{' '}
              <strong>
                {room.targetMode === 'random'
                  ? 'Random per round'
                  : room.targetNumber ?? 24}
              </strong>
              . Ace = 1, Jack = 11, Queen = 12, King = 13. First correct
              expression wins 1 point and ends the round.
            </div>

            <div className="reaction-row" data-testid="lobby-reaction-bar">
              <div className="reaction-bar" role="group" aria-label="Send reaction">
                {REACTION_EMOJIS.map((emoji) => (
                  <button
                    key={emoji}
                    type="button"
                    className="reaction-btn"
                    data-testid={`reaction-${emoji}`}
                    onClick={() => handleSendReaction(emoji)}
                  >
                    {emoji}
                  </button>
                ))}
              </div>
              {reactions.length > 0 && (
                <div className="floating-reactions" aria-live="polite">
                  {reactions.map((r) => (
                    <span key={r.id} className="reaction-toast">
                      {r.emoji} {r.nickname}
                    </span>
                  ))}
                </div>
              )}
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
                <span className="pill pill-target" data-testid="topbar-target">
                  Target: {activeTarget}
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
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                {isPlaying && (
                  <button
                    type="button"
                    className={`btn btn-secondary btn-small btn-skip ${
                      me?.votedSkip ? 'voted' : ''
                    }`}
                    data-testid="vote-skip-btn"
                    disabled={Boolean(me?.votedSkip)}
                    onClick={handleVoteSkip}
                  >
                    {me?.votedSkip ? 'Voted Skip' : 'Vote to Skip'} (
                    {room.currentRound?.skipVotesCount ?? 0}/
                    {room.currentRound?.skipVotesNeeded ??
                      Math.max(
                        1,
                        Math.ceil(
                          (room.players.filter((p) => p.connected).length || 1) /
                            2
                        )
                      )}
                    )
                  </button>
                )}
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
                    {p.streak >= 2 && (
                      <span
                        className="pill pill-streak"
                        data-testid={`streak-badge-${p.nickname}`}
                      >
                        🔥 {p.streak}-Win Streak
                      </span>
                    )}
                    {!p.connected && (
                      <span className="pill pill-offline">Off</span>
                    )}
                  </span>
                  <span className="score-chip-pts">{p.score} pts</span>
                </div>
              ))}
            </div>

            <section className="felt-table" aria-label="24 Rush card table">
              <div className="table-header-row">
                <div className="target-banner" data-testid="table-target-banner">
                  Target: <strong>{activeTarget}</strong>
                </div>
                <div className="reaction-bar" role="group" aria-label="Send reaction">
                  {REACTION_EMOJIS.map((emoji) => (
                    <button
                      key={emoji}
                      type="button"
                      className="reaction-btn"
                      data-testid={`reaction-${emoji}`}
                      onClick={() => handleSendReaction(emoji)}
                    >
                      {emoji}
                    </button>
                  ))}
                </div>
              </div>

              {reactions.length > 0 && (
                <div className="floating-reactions" aria-live="polite" data-testid="floating-reactions">
                  {reactions.map((r) => (
                    <span key={r.id} className="reaction-toast">
                      {r.emoji} {r.nickname}
                    </span>
                  ))}
                </div>
              )}

              {room.phase === 'round_over' && room.roundResult && (() => {
                const rr = room.roundResult;
                const roundTarget = rr.targetNumber ?? activeTarget;
                const primarySolution =
                  rr.winningExpression || rr.sampleSolution || rr.revealedSolution;
                return (
                  <div
                    className={`round-banner ${
                      rr.outcome === 'won' ? 'alert-success' : 'alert-info'
                    }`}
                    data-testid="round-result-banner"
                  >
                    {rr.outcome === 'won' ? (
                      <>
                        <strong>
                          {rr.winnerNickname} won Round {room.roundNumber}! (+1 pt)
                        </strong>
                        <span>
                          Solution:{' '}
                          <code>
                            {primarySolution} = {roundTarget}
                          </code>
                        </span>
                      </>
                    ) : (
                      <>
                        <strong>
                          {rr.reason === 'skipped'
                            ? `Round ${room.roundNumber} skipped by vote.`
                            : `Time's up! No one solved Round ${room.roundNumber}.`}
                        </strong>
                        {primarySolution && (
                          <span>
                            Valid solution:{' '}
                            <code>
                              {primarySolution} = {roundTarget}
                            </code>
                          </span>
                        )}
                      </>
                    )}
                    {rr.alternateSolution && rr.alternateSolution !== primarySolution && (
                      <span className="helper-note" data-testid="alternate-solution">
                        Another way:{' '}
                        <code>
                          {rr.alternateSolution} = {roundTarget}
                        </code>
                      </span>
                    )}
                    {typeof rr.solutionCount === 'number' && rr.solutionCount > 0 && (
                      <span className="helper-note" data-testid="solution-count">
                        {rr.solutionCount} total solution
                        {rr.solutionCount === 1 ? '' : 's'}
                      </span>
                    )}
                    <span className="helper-note">
                      {room.roundNumber >= room.totalRounds
                        ? `Showing final results in ${nextRoundSec}s…`
                        : `Next round in ${nextRoundSec}s…`}
                    </span>
                  </div>
                );
              })()}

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
                    Tap cards and operators to build {activeTarget}…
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
                  {submitting ? 'Checking…' : `Submit = ${activeTarget}`}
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
                  ? `won by ${room.roundResult.winnerNickname} with ${room.roundResult.winningExpression} = ${room.roundResult.targetNumber ?? activeTarget}`
                  : `${room.roundResult.reason === 'skipped' ? 'skipped' : 'timed out'} — sample solution: ${room.roundResult.sampleSolution || room.roundResult.revealedSolution} = ${room.roundResult.targetNumber ?? activeTarget}`}
              </div>
            )}

            {Array.isArray(room.matchResult.mvpAwards) &&
              room.matchResult.mvpAwards.length > 0 && (
                <div className="form-stack" data-testid="mvp-awards">
                  <h3>MVP Awards</h3>
                  <div className="mvp-grid">
                    {room.matchResult.mvpAwards.map((award, idx) => (
                      <div
                        key={award.id || `${award.title || award.award}-${idx}`}
                        className="mvp-card"
                      >
                        <span className="mvp-icon">{award.icon || '🏅'}</span>
                        <div>
                          <div className="mvp-title">
                            {award.title || award.award || 'MVP'}
                          </div>
                          <div className="helper-note">
                            <strong>{award.nickname}</strong>
                            {award.detail || award.value
                              ? ` • ${award.detail || award.value}`
                              : ''}
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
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
                        {p.bestStreak >= 2 && (
                          <span className="pill pill-streak">
                            🔥 {p.bestStreak} Best Streak
                          </span>
                        )}
                      </span>
                      <strong>{p.score} pts</strong>
                    </li>
                  );
                })}
              </ul>
            </div>

            {isHost && (
              <div className="host-settings-box form-stack" data-testid="rematch-options">
                <h3>Rematch Settings</h3>
                <div className="field-label">
                  <span>Round Time Limit</span>
                  <div className="time-options">
                    {TIME_OPTIONS.map((opt) => (
                      <button
                        key={opt.label}
                        type="button"
                        className={`time-chip ${rematchDurationMs === opt.value ? 'active' : ''}`}
                        onClick={() => setRematchDurationMs(opt.value)}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="field-label">
                  <span>Difficulty</span>
                  <div className="time-options">
                    {DIFFICULTY_OPTIONS.map((opt) => (
                      <button
                        key={opt.value}
                        type="button"
                        className={`time-chip ${rematchDifficulty === opt.value ? 'active' : ''}`}
                        onClick={() => setRematchDifficulty(opt.value)}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="field-label">
                  <span>Target Number</span>
                  <TargetModeSelector
                    targetMode={rematchTargetMode}
                    targetNumber={rematchTargetNumber}
                    testIdPrefix="rematch-target"
                    onChange={({ targetMode: nextMode, targetNumber: nextNum }) => {
                      setRematchTargetMode(nextMode);
                      setRematchTargetNumber(nextNum);
                    }}
                  />
                </div>
              </div>
            )}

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
