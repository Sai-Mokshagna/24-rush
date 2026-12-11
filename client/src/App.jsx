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
const AUTH_TOKEN_KEY = '24rush.authToken.v1';
const API_BASE = (import.meta.env.VITE_API_URL || '').replace(/\/+$/, '');

function loadAuthToken() {
  try {
    return window.localStorage.getItem(AUTH_TOKEN_KEY) || '';
  } catch {
    return '';
  }
}

function saveAuthToken(token) {
  try {
    if (token) {
      window.localStorage.setItem(AUTH_TOKEN_KEY, token);
    } else {
      window.localStorage.removeItem(AUTH_TOKEN_KEY);
    }
  } catch {
    // Ignore storage errors
  }
}

function apiFetch(path, options = {}) {
  const url = API_BASE ? `${API_BASE}${path}` : path;
  const token = loadAuthToken();
  const headers = { ...(options.headers || {}) };
  if (token && !headers.Authorization) {
    headers.Authorization = `Bearer ${token}`;
  }
  return fetch(url, {
    credentials: API_BASE ? 'include' : 'same-origin',
    ...options,
    headers
  });
}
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

const NUMPAD_KEY_MAP = {
  Numpad0: '0',
  Numpad1: '1',
  Numpad2: '2',
  Numpad3: '3',
  Numpad4: '4',
  Numpad5: '5',
  Numpad6: '6',
  Numpad7: '7',
  Numpad8: '8',
  Numpad9: '9',
  NumpadAdd: '+',
  NumpadSubtract: '-',
  NumpadMultiply: '*',
  NumpadDivide: '/',
  NumpadEnter: 'Enter'
};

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

function Icon({ name, size = 15, className = '' }) {
  const props = {
    width: size,
    height: size,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.5,
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
    className: className ? `icon ${className}` : 'icon',
    'aria-hidden': 'true'
  };

  switch (name) {
    case 'calendar':
      return (
        <svg {...props}>
          <rect x="3" y="4" width="18" height="18" rx="2" />
          <path d="M16 2v4M8 2v4M3 10h18" />
        </svg>
      );
    case 'trophy':
      return (
        <svg {...props}>
          <path d="M6 9H4.5a2.5 2.5 0 0 1 0-5H6M18 9h1.5a2.5 2.5 0 0 0 0-5H18" />
          <path d="M4 22h16M10 14.66V17c0 .55-.47.98-.97 1.21C7.85 18.75 7 20.24 7 22M14 14.66V17c0 .55.47.98.97 1.21C16.15 18.75 17 20.24 17 22" />
          <path d="M18 2H6v7a6 6 0 0 0 12 0V2Z" />
        </svg>
      );
    case 'award':
      return (
        <svg {...props}>
          <circle cx="12" cy="8" r="6" />
          <path d="M15.477 12.89 17 22l-5-3-5 3 1.523-9.11" />
        </svg>
      );
    case 'users':
      return (
        <svg {...props}>
          <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
          <circle cx="9" cy="7" r="4" />
          <path d="M22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75" />
        </svg>
      );
    case 'palette':
      return (
        <svg {...props}>
          <circle cx="13.5" cy="6.5" r=".5" fill="currentColor" />
          <circle cx="17.5" cy="10.5" r=".5" fill="currentColor" />
          <circle cx="8.5" cy="7.5" r=".5" fill="currentColor" />
          <circle cx="6.5" cy="12.5" r=".5" fill="currentColor" />
          <path d="M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10c.926 0 1.648-.746 1.648-1.688 0-.437-.18-.835-.437-1.125-.29-.289-.438-.652-.438-1.125a1.64 1.64 0 0 1 1.668-1.668h1.996c3.051 0 5.555-2.503 5.555-5.554C21.965 6.012 17.461 2 12 2Z" />
        </svg>
      );
    case 'copy':
      return (
        <svg {...props}>
          <rect x="9" y="9" width="13" height="13" rx="2" />
          <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
        </svg>
      );
    case 'check':
      return (
        <svg {...props}>
          <path d="M20 6 9 17l-5-5" />
        </svg>
      );
    case 'undo':
      return (
        <svg {...props}>
          <path d="M3 7v6h6" />
          <path d="M21 17a9 9 0 0 0-9-9 9 9 0 0 0-6 2.3L3 13" />
        </svg>
      );
    case 'trash':
      return (
        <svg {...props}>
          <path d="M3 6h18M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2" />
        </svg>
      );
    case 'skip':
      return (
        <svg {...props}>
          <polygon points="5 4 15 12 5 20 5 4" />
          <line x1="19" y1="5" x2="19" y2="19" />
        </svg>
      );
    case 'close':
      return (
        <svg {...props}>
          <path d="M18 6 6 18M6 6l12 12" />
        </svg>
      );
    case 'play':
      return (
        <svg {...props}>
          <polygon points="6 3 20 12 6 21 6 3" />
        </svg>
      );
    case 'plus':
      return (
        <svg {...props}>
          <path d="M12 5v14M5 12h14" />
        </svg>
      );
    case 'logout':
      return (
        <svg {...props}>
          <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9" />
        </svg>
      );
    default:
      return null;
  }
}

function StudioDialog({ open, onClose, title, testId, children }) {
  const dialogRef = useRef(null);
  const titleId = React.useId();

  useEffect(() => {
    const el = dialogRef.current;
    if (!el) return;
    if (open && !el.open) {
      el.showModal();
    } else if (!open && el.open) {
      el.close();
    }
  }, [open]);

  useEffect(() => {
    const el = dialogRef.current;
    if (!el || 'closedBy' in HTMLDialogElement.prototype) return;
    let pressedOutside = false;
    const isOutside = (e) => {
      const r = el.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    const onDown = (e) => {
      pressedOutside = el.open && isOutside(e);
    };
    const onUp = (e) => {
      if (pressedOutside && el.open && isOutside(e)) {
        el.close();
      }
      pressedOutside = false;
    };
    el.addEventListener('pointerdown', onDown);
    el.addEventListener('pointerup', onUp);
    return () => {
      el.removeEventListener('pointerdown', onDown);
      el.removeEventListener('pointerup', onUp);
    };
  }, []);

  return (
    <dialog
      ref={dialogRef}
      className="studio-dialog"
      aria-labelledby={titleId}
      data-testid={testId}
      {...{ closedby: 'any' }}
      onClose={() => onClose?.()}
    >
      <div className="dialog-head">
        <h2 id={titleId} className="dialog-title">
          {title}
        </h2>
        <button
          type="button"
          className="btn-icon"
          onClick={() => dialogRef.current?.close()}
          aria-label={`Close ${title}`}
        >
          <Icon name="close" size={16} />
        </button>
      </div>
      <div className="dialog-body">{children}</div>
    </dialog>
  );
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
        className="seg-control"
        role="group"
        aria-label="Target number mode"
        data-testid={`${testIdPrefix}-options`}
      >
        {TARGET_PRESETS.map((num) => (
          <button
            key={num}
            type="button"
            disabled={disabled}
            className={`seg-btn ${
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
          className={`seg-btn ${isCustom ? 'active' : ''}`}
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
          className={`seg-btn ${targetMode === 'random' ? 'active' : ''}`}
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
  const [showThemes, setShowThemes] = useState(false);
  const [showTips, setShowTips] = useState(false);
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
  const pendingDigitRef = useRef(null);

  // Check invited room code on mount if not restoring a different session
  useEffect(() => {
    if (!inviteCode) {
      return;
    }
    let cancelled = false;
    apiFetch(`/api/rooms/${encodeURIComponent(inviteCode)}`)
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
      apiFetch('/api/config')
        .then((r) => r.json())
        .catch(() => null),
      apiFetch('/api/auth/me')
        .then((r) => r.json())
        .catch(() => null)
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
        apiFetch('/api/friends')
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
      apiFetch('/api/profile/sync', {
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
            const res = await apiFetch('/api/auth/google', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                credential: response.credential,
                guestStats: loadLocalStats()
              })
            });
            const data = await res.json();
            if (data?.ok && data.user) {
              setLobbyError('');
              if (data.sessionToken) {
                saveAuthToken(data.sessionToken);
              }
              setGoogleUser(data.user);
              const merged = mergeStats(loadLocalStats(), data.user.stats);
              saveLocalStats(merged);
              setStats(merged);
              setCreateNickname((prev) => prev || data.user.name || '');
              setJoinNickname((prev) => prev || data.user.name || '');
              // Reconnect socket so the new session token is sent in handshake
              if (socketRef.current) {
                socketRef.current.auth = { token: data.sessionToken || loadAuthToken() };
                socketRef.current.disconnect();
                socketRef.current.connect();
              }
              apiFetch('/api/friends')
                .then((r) => r.json())
                .then((fData) => {
                  if (fData?.ok) setFriendsState(fData);
                })
                .catch(() => {});
            } else {
              setLobbyError(data?.error || 'Google sign-in failed on server');
            }
          } catch {
            setLobbyError('Google sign-in request failed — please try again');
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
    const socket = io(API_BASE || undefined, {
      auth: { token: loadAuthToken() },
      withCredentials: true,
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

    socket.on('kicked_from_room', (payload) => {
      saveSession(null);
      setRoom(null);
      setPlayerId(null);
      setTokens([]);
      setPrivateFeedback(null);
      setInviteCode('');
      setJoinRoomCode('');
      setInviteStatus(null);
      setLobbyError(
        payload?.reason || 'You were removed from the room by the host.'
      );
      window.history.replaceState(null, '', '/');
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
    await apiFetch('/api/auth/logout', { method: 'POST' }).catch(() => {});
    saveAuthToken(null);
    setGoogleUser(null);
    setFriendsState(null);
    setIncomingInvite(null);
    if (socketRef.current) {
      socketRef.current.auth = { token: '' };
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
  const isRoundOver = room?.phase === 'round_over';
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
      const res = await apiFetch('/api/friends/request', {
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
      const res = await apiFetch('/api/friends/respond', {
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
      const res = await apiFetch(`/api/friends/${encodeURIComponent(friendSub)}`, {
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
    if (!socketRef.current || !isHost || busyAction) return;
    setBusyAction(true);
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
        setBusyAction(false);
        if (!res?.ok) {
          setLobbyError(res?.error || 'Could not start rematch');
          return;
        }
        if (res.state) {
          const now = Date.now();
          setNowMs(now);
          setRoom(res.state);
          if (typeof res.state.serverTime === 'number') {
            setClockOffsetMs(res.state.serverTime - now);
          }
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
    apiFetch('/api/leaderboard')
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
    apiFetch('/api/daily')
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
    apiFetch('/api/daily/submit', {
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

  const handleKickPlayer = (targetPlayerId) => {
    if (!socketRef.current || !isHost || !targetPlayerId) return;
    setLobbyError('');
    socketRef.current.emit('kick_player', { targetPlayerId }, (res) => {
      if (!res?.ok) {
        setLobbyError(res?.error || 'Could not kick player');
      }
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

    const clearPendingOne = () => {
      if (pendingDigitRef.current) {
        window.clearTimeout(pendingDigitRef.current.timerId);
        pendingDigitRef.current = null;
      }
    };

    const getCardsAndUsed = () => ({
      cards: activeDaily
        ? dailyData?.cards || []
        : room?.currentRound?.cards || [],
      usedSet: activeDaily ? dailyUsedCardIds : usedCardIds
    });

    const selectCardByValue = (val) => {
      const { cards, usedSet } = getCardsAndUsed();
      const match = cards.find((c) => c.value === val && !usedSet.has(c.id));
      if (!match) return false;
      if (activeDaily) {
        handleDailyTapCard(match);
      } else {
        handleTapCard(match);
      }
      return true;
    };

    const flushPendingOne = () => {
      if (pendingDigitRef.current) {
        clearPendingOne();
        selectCardByValue(1);
      }
    };

    const onKeyDown = (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey) {
        return;
      }
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement ||
        e.target instanceof HTMLSelectElement ||
        e.target?.isContentEditable
      ) {
        return;
      }

      const key = NUMPAD_KEY_MAP[e.code] || e.key;

      if (key >= '0' && key <= '9') {
        e.preventDefault();
        if (pendingDigitRef.current) {
          clearPendingOne();
          if (key >= '0' && key <= '3') {
            const twoDigit = 10 + Number(key);
            if (selectCardByValue(twoDigit)) {
              return;
            }
          }
          selectCardByValue(1);
          selectCardByValue(key === '0' ? 10 : Number(key));
          return;
        }

        if (key === '1') {
          const { cards, usedSet } = getCardsAndUsed();
          const hasTeenCard = cards.some(
            (c) => c.value >= 10 && c.value <= 13 && !usedSet.has(c.id)
          );
          if (!hasTeenCard) {
            selectCardByValue(1);
            return;
          }
          const hasOneCard = cards.some(
            (c) => c.value === 1 && !usedSet.has(c.id)
          );
          const timerId = window.setTimeout(
            () => {
              pendingDigitRef.current = null;
              if (hasOneCard) {
                selectCardByValue(1);
              }
            },
            hasOneCard ? 350 : 900
          );
          pendingDigitRef.current = { timerId };
          return;
        }

        selectCardByValue(key === '0' ? 10 : Number(key));
        return;
      }

      const cardVal = mapKeyToCardValue(key);
      if (cardVal !== null) {
        e.preventDefault();
        flushPendingOne();
        selectCardByValue(cardVal);
        return;
      }

      if (key === '+' || key === '-' || key === '*' || key === '/') {
        e.preventDefault();
        flushPendingOne();
        if (activeDaily) {
          insertDailyToken({ type: 'op', value: key });
        } else {
          handleTapOp(key);
        }
      } else if (key === '(' || key === ')') {
        e.preventDefault();
        flushPendingOne();
        if (activeDaily) {
          insertDailyToken({ type: 'paren', value: key });
        } else {
          handleTapParen(key);
        }
      } else if (key === 'Backspace') {
        e.preventDefault();
        if (pendingDigitRef.current) {
          clearPendingOne();
          return;
        }
        if (activeDaily) {
          handleDailyUndo();
        } else {
          handleUndo();
        }
      } else if (key === 'Delete' && !activeDaily) {
        e.preventDefault();
        flushPendingOne();
        handleDeleteForward();
      } else if (key === 'ArrowLeft' && !activeDaily) {
        e.preventDefault();
        flushPendingOne();
        setCursorIndex((prev) => Math.max(0, Math.min(prev, tokens.length) - 1));
      } else if (key === 'ArrowRight' && !activeDaily) {
        e.preventDefault();
        flushPendingOne();
        setCursorIndex((prev) => Math.min(tokens.length, prev + 1));
      } else if (key === 'Home' && !activeDaily) {
        e.preventDefault();
        flushPendingOne();
        setCursorIndex(0);
      } else if (key === 'End' && !activeDaily) {
        e.preventDefault();
        flushPendingOne();
        setCursorIndex(tokens.length);
      } else if (key === 'Escape') {
        e.preventDefault();
        clearPendingOne();
        if (activeDaily) {
          handleDailyClear();
        } else {
          handleClear();
        }
      } else if (key === 'Enter') {
        e.preventDefault();
        flushPendingOne();
        if (activeDaily) {
          handleDailySubmit();
        } else {
          handleSubmit();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      clearPendingOne();
      window.removeEventListener('keydown', onKeyDown);
    };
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
      {/* ==================== TOP BAR ==================== */}
      <header className="app-header">
        <div className="app-header-inner">
          <div className="brand-link">
            <span className="brand-mark" aria-hidden="true">
              24
            </span>
            <span className="brand-name">24 Rush</span>
          </div>

          <nav className="header-nav" aria-label="Primary navigation">
            <button
              type="button"
              className="header-nav-btn"
              data-testid="open-daily-btn"
              onClick={handleOpenDaily}
            >
              <Icon name="calendar" size={15} />
              <span>Daily</span>
            </button>
            <button
              type="button"
              className="header-nav-btn"
              data-testid="open-tips-btn"
              onClick={() => setShowTips(true)}
            >
              <Icon name="award" size={15} />
              <span>Tips</span>
            </button>
            <button
              type="button"
              className="header-nav-btn"
              data-testid="open-leaderboard-btn"
              onClick={handleOpenLeaderboard}
            >
              <Icon name="trophy" size={15} />
              <span>Leaderboard</span>
            </button>
            <button
              type="button"
              className="header-nav-btn"
              data-testid="toggle-friends-btn"
              onClick={() => setShowFriends(true)}
            >
              <Icon name="users" size={15} />
              <span>Friends</span>
              {friendsState?.incomingRequests?.length > 0 && (
                <span className="nav-badge">
                  {friendsState.incomingRequests.length}
                </span>
              )}
              {!friendsState?.incomingRequests?.length &&
                friendsState?.friends?.some((f) => f.online) && (
                  <span className="nav-badge">
                    {friendsState.friends.filter((f) => f.online).length}
                  </span>
                )}
            </button>
            <button
              type="button"
              className="header-nav-btn"
              data-testid="toggle-achievements-btn"
              onClick={() => setShowAchievements(true)}
            >
              <Icon name="award" size={15} />
              <span data-testid="player-level-badge">Lv. {levelInfo.level}</span>
              <span className="nav-badge">
                {stats.unlockedAchievements.length}/{googleConfig.achievements.length}
              </span>
            </button>
          </nav>

          <div className="header-actions">
            <button
              type="button"
              className="header-nav-btn"
              data-testid="open-themes-btn"
              onClick={() => setShowThemes(true)}
            >
              <Icon name="palette" size={15} />
              <span>Theme</span>
            </button>

            {googleUser ? (
              <div
                key="authed"
                className="user-pill"
                data-testid="google-user-chip"
              >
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
                  className="btn-icon"
                  data-testid="google-logout-btn"
                  onClick={handleLogout}
                  title="Sign Out"
                  aria-label="Sign Out"
                >
                  <Icon name="logout" size={15} />
                </button>
              </div>
            ) : googleConfig.googleEnabled ? (
              <div
                key="guest-google"
                ref={googleBtnRef}
                data-testid="google-signin-btn"
              />
            ) : (
              <span
                key="guest-pill"
                className="guest-badge"
                data-testid="google-setup-note"
                title="Set GOOGLE_CLIENT_ID on the server to enable Google Sign-In"
              >
                Guest ·{' '}
                <span data-testid="player-xp-text">{levelInfo.xp} XP</span>
              </span>
            )}
          </div>
        </div>
      </header>

      <main className="main-wrap">
        {achievementToast && (
          <div
            className="banner banner-success toast-banner"
            role="status"
            data-testid="achievement-toast"
          >
            {typeof achievementToast === 'string' ? (
              achievementToast
            ) : (
              <span>
                {achievementToast.icon} Achievement Unlocked:{' '}
                <strong>{achievementToast.title}</strong> (+20 XP)
              </span>
            )}
          </div>
        )}

        {incomingInvite && (
          <div
            className="banner banner-info invite-toast"
            role="alert"
            data-testid="incoming-room-invite"
          >
            <div>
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

        {/* ==================== LANDING VIEW ==================== */}
        {!room && (
          <div className="form-stack">
            {inviteCode && inviteStatus?.checked && (
              <div
                className={`banner ${inviteStatus.exists ? 'banner-info' : 'banner-error'}`}
                data-testid="invite-banner"
              >
                {inviteStatus.exists
                  ? `Invited to room ${inviteStatus.room.roomCode} (${inviteStatus.room.playerCount}/${inviteStatus.room.maxPlayers} players, ${inviteStatus.room.phase}).`
                  : `Room ${inviteCode} was not found or has already ended.`}
              </div>
            )}

            {lobbyError && (
              <div className="banner banner-error" role="alert">
                {lobbyError}
              </div>
            )}

            <div className="split-layout">
              <section className="panel form-stack" aria-label="Create a room">
                <div className="panel-header">
                  <div>
                    <h1 className="panel-title">Create a Match</h1>
                    <p className="panel-subtitle">
                      Use all 4 cards once with + − × ÷ ( ). Invite up to 8 players.
                    </p>
                  </div>
                </div>

                <form onSubmit={handleCreateRoom} className="form-stack">
                  <label className="field-label">
                    <span>Your Nickname</span>
                    <input
                      type="text"
                      maxLength={20}
                      placeholder="e.g. AceSolver"
                      className="text-input"
                      data-testid="create-nickname"
                      value={createNickname}
                      onChange={(e) => setCreateNickname(e.target.value)}
                    />
                  </label>

                  <div className="field-label">
                    <span>Round Time Limit</span>
                    <div
                      className="seg-control"
                      role="group"
                      aria-label="Round time limit"
                      data-testid="time-limit-options"
                    >
                      {TIME_OPTIONS.map((opt) => (
                        <button
                          key={opt.label}
                          type="button"
                          className={`seg-btn ${roundDurationMs === opt.value ? 'active' : ''}`}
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
                      className="seg-control"
                      role="group"
                      aria-label="Hand difficulty"
                      data-testid="difficulty-options"
                    >
                      {DIFFICULTY_OPTIONS.map((opt) => (
                        <button
                          key={opt.value}
                          type="button"
                          className={`seg-btn ${difficulty === opt.value ? 'active' : ''}`}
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
                    className="btn btn-primary btn-full"
                    data-testid="create-room-btn"
                    disabled={!connected || busyAction}
                  >
                    Create Room &amp; Get Code
                  </button>
                </form>
              </section>

              <div className="right-column-stack">
                <section className="panel form-stack" aria-label="Join a room">
                  <div className="panel-header">
                    <div>
                      <h2 className="panel-title">Join a Table</h2>
                      <p className="panel-subtitle">
                        Enter a 5-character room code from a friend.
                      </p>
                    </div>
                  </div>

                  <form onSubmit={handleJoinRoom} className="form-stack">
                    <label className="field-label">
                      <span>Room Code</span>
                      <input
                        type="text"
                        maxLength={5}
                        placeholder="123"
                        className="text-input code-input"
                        data-testid="join-room-code"
                        value={joinRoomCode}
                        onChange={(e) =>
                          setJoinRoomCode(e.target.value.toUpperCase())
                        }
                      />
                    </label>
                    <label className="field-label">
                      <span>Your Nickname</span>
                      <input
                        type="text"
                        maxLength={20}
                        placeholder="e.g. CardShark"
                        className="text-input"
                        data-testid="join-nickname"
                        value={joinNickname}
                        onChange={(e) => setJoinNickname(e.target.value)}
                      />
                    </label>
                    <button
                      type="submit"
                      className="btn btn-secondary btn-full"
                      data-testid="join-room-btn"
                      disabled={!connected || busyAction}
                    >
                      Join Room
                    </button>
                  </form>
                </section>

                <section className="daily-callout" aria-label="Daily challenge">
                  <span className="daily-callout-eyebrow">
                    Solo Ranked Puzzle
                  </span>
                  <h3 className="panel-title">Today&apos;s Daily Challenge</h3>
                  <p className="panel-subtitle">
                    One shared 4-card hand for everyone today. Solve it as fast as
                    you can and rank on the Daily Leaderboard.
                  </p>
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={handleOpenDaily}
                  >
                    <Icon name="calendar" size={15} />
                    <span>Play Daily Challenge</span>
                  </button>
                </section>
              </div>
            </div>
          </div>
        )}

        {/* ==================== LOBBY VIEW ==================== */}
        {room && room.phase === 'lobby' && (
          <section className="split-layout" data-testid="lobby-view">
            <div className="panel form-stack">
              <div className="code-block">
                <div>
                  <div className="helper-note">Room Code</div>
                  <div
                    className="room-code-badge"
                    data-testid="room-code-display"
                  >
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
                    <Icon name={copiedLink ? 'check' : 'copy'} size={15} />
                    <span>{copiedLink ? 'Copied' : 'Copy Invite Link'}</span>
                  </button>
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

              <div className="invite-url-bar" data-testid="invite-link-text">
                <span>Share:</span>
                <code>{inviteLink}</code>
              </div>

              <div className="form-stack">
                <div className="panel-header" style={{ marginBottom: 0 }}>
                  <h2 className="panel-title">
                    Players ({room.players.length}/{room.maxPlayers})
                  </h2>
                  <span className="helper-note">Min {room.minPlayersToStart} to start</span>
                </div>
                <ul className="list-table" data-testid="lobby-player-list">
                  {room.players.map((p) => (
                    <li key={p.id} className="list-row">
                      <span className="player-name">
                        <span className="avatar-circle" aria-hidden="true">
                          {p.nickname.slice(0, 1).toUpperCase()}
                        </span>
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
                      <div className="lobby-actions">
                        {isHost && p.id !== me?.id && (
                          <button
                            type="button"
                            className="btn btn-danger btn-small"
                            data-testid={`kick-player-${p.nickname}`}
                            onClick={() => handleKickPlayer(p.id)}
                          >
                            Kick
                          </button>
                        )}
                        <span
                          className={`status-dot ${p.connected ? 'online' : 'offline'}`}
                          title={p.connected ? 'Connected' : 'Reconnecting'}
                          aria-label={p.connected ? 'Connected' : 'Reconnecting'}
                        />
                      </div>
                    </li>
                  ))}
                </ul>
              </div>

              <div className="form-stack" data-testid="lobby-reaction-bar">
                <div
                  className="reaction-bar"
                  role="group"
                  aria-label="Send reaction"
                >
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
            </div>

            <div className="panel form-stack">
              <div className="panel-header" style={{ marginBottom: 0 }}>
                <div>
                  <h2 className="panel-title">Match Setup</h2>
                  <p className="panel-subtitle">
                    {isHost
                      ? 'Adjust rules before dealing.'
                      : `Hosted by ${hostPlayer?.nickname ?? 'Host'}`}
                  </p>
                </div>
              </div>

              {isHost && (
                <div
                  className="host-settings-box form-stack"
                  data-testid="lobby-host-settings"
                >
                  <div className="field-label">
                    <span>Round Time Limit</span>
                    <div className="seg-control">
                      {TIME_OPTIONS.map((opt) => (
                        <button
                          key={opt.label}
                          type="button"
                          className={`seg-btn ${room.roundDurationMs === opt.value ? 'active' : ''}`}
                          onClick={() =>
                            handleUpdateRoomSettings({
                              roundDurationMs: opt.value
                            })
                          }
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="field-label">
                    <span>Difficulty</span>
                    <div className="seg-control">
                      {DIFFICULTY_OPTIONS.map((opt) => (
                        <button
                          key={opt.value}
                          type="button"
                          className={`seg-btn ${(room.difficulty || 'all') === opt.value ? 'active' : ''}`}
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
                      onChange={({
                        targetMode: nextMode,
                        targetNumber: nextNum
                      }) =>
                        handleUpdateRoomSettings({
                          targetMode: nextMode,
                          targetNumber: nextNum === '' ? 24 : nextNum
                        })
                      }
                    />
                  </div>
                </div>
              )}

              <div className="banner banner-info">
                <span>
                  <strong>{room.totalRounds} rounds</strong> ·{' '}
                  {hasTimeLimit ? `${maxRoundSec}s` : 'No time limit'} ·
                  Difficulty:{' '}
                  <strong style={{ textTransform: 'capitalize' }}>
                    {room.difficulty || 'all'}
                  </strong>{' '}
                  · Target:{' '}
                  <strong>
                    {room.targetMode === 'random'
                      ? 'Random per round'
                      : room.targetNumber ?? 24}
                  </strong>
                  . Ace = 1, Jack = 11, Queen = 12, King = 13. First valid
                  expression wins 1 point.
                </span>
              </div>

              <button
                type="button"
                className="btn btn-primary btn-full"
                data-testid="start-game-btn"
                onClick={handleStartGame}
                disabled={
                  !isHost || room.players.length < room.minPlayersToStart
                }
              >
                <Icon name="play" size={15} />
                <span>Start Game</span>
              </button>

              {!isHost && (
                <p
                  className="helper-note"
                  data-testid="start-disabled-reason"
                >
                  Waiting for {hostPlayer?.nickname ?? 'the host'} to start the
                  game.
                </p>
              )}
              {isHost && room.players.length < room.minPlayersToStart && (
                <p
                  className="helper-note"
                  data-testid="start-disabled-reason"
                >
                  Need at least {room.minPlayersToStart} players to start (share
                  the invite link).
                </p>
              )}
            </div>
          </section>
        )}

        {/* ==================== ACTIVE GAME VIEW ==================== */}
        {room && (isPlaying || isRoundOver) && (
          <div className="arena">
            <div className="arena-bar">
              <div className="arena-meta">
                <span className="round-badge" data-testid="round-indicator">
                  Round {room.roundNumber} / {room.totalRounds}
                </span>
                <span className="pill pill-target" data-testid="topbar-target">
                  Target: {activeTarget}
                </span>
                {hasTimeLimit ? (
                  <div className="arena-timer-group">
                    <span
                      className={`timer-pill ${remainingSec <= 10 ? 'urgent' : ''}`}
                      data-testid="round-timer"
                    >
                      {remainingSec}s
                    </span>
                  </div>
                ) : (
                  <span className="timer-pill" data-testid="round-timer">
                    Untimed
                  </span>
                )}
              </div>

              <div className="lobby-actions">
                {isPlaying && (
                  <button
                    type="button"
                    className={`btn btn-small ${me?.votedSkip ? 'btn-primary' : 'btn-secondary'}`}
                    data-testid="vote-skip-btn"
                    onClick={handleVoteSkip}
                  >
                    <Icon name="skip" size={15} />
                    <span>
                      {me?.votedSkip ? 'Voted Skip' : 'Vote to Skip'} (
                      {room.currentRound?.skipVotesCount ?? 0}/
                      {room.currentRound?.skipVotesNeeded ?? 1})
                    </span>
                  </button>
                )}
                <button
                  type="button"
                  className="btn btn-secondary btn-small"
                  data-testid="copy-invite-btn"
                  onClick={handleCopyInvite}
                >
                  <Icon name={copiedLink ? 'check' : 'copy'} size={15} />
                  <span>{copiedLink ? 'Copied' : 'Invite'}</span>
                </button>
                <button
                  type="button"
                  className="btn btn-danger btn-small"
                  data-testid="leave-room-btn"
                  onClick={handleLeaveRoom}
                >
                  Leave
                </button>
              </div>

              {hasTimeLimit && (
                <div className="arena-timer-track" aria-hidden="true">
                  <div
                    className={`arena-timer-fill ${remainingSec <= 10 ? 'urgent' : ''}`}
                    style={{
                      width: `${
                        maxRoundSec > 0
                          ? Math.max(
                              0,
                              Math.min(100, (remainingSec / maxRoundSec) * 100)
                            )
                          : 0
                      }%`
                    }}
                  />
                </div>
              )}
            </div>

            <div className="scoreboard" data-testid="scoreboard">
              {room.players.map((p) => (
                <div
                  key={p.id}
                  className={`score-cell ${p.id === me?.id ? 'is-me' : ''}`}
                  data-testid={`score-player-${p.nickname}`}
                >
                  <div className="score-cell-name">
                    <strong>
                      {p.nickname} {p.id === me?.id ? '(You)' : ''}
                    </strong>
                    {p.streak >= 2 && (
                      <span
                        className="pill pill-streak"
                        data-testid={`streak-badge-${p.nickname}`}
                      >
                        {p.streak}-Win Streak
                      </span>
                    )}
                    {p.votedSkip && isPlaying && (
                      <span className="helper-note">Voted skip</span>
                    )}
                  </div>
                  <div className="lobby-actions" style={{ alignItems: 'center' }}>
                    {isHost && p.id !== me?.id && (
                      <button
                        type="button"
                        className="btn btn-danger btn-small"
                        data-testid={`kick-player-${p.nickname}`}
                        onClick={() => handleKickPlayer(p.id)}
                      >
                        Kick
                      </button>
                    )}
                    <span className="score-cell-pts">{p.score}</span>
                  </div>
                </div>
              ))}
            </div>

            <section className="board-stage">
              <div className="table-header-row">
                <div className="target-hero" data-testid="table-target-banner">
                  <span className="target-hero-label">Make</span>
                  <span className="target-hero-value">{activeTarget}</span>
                </div>

                <div
                  className="reaction-strip"
                  role="group"
                  aria-label="Send reaction"
                >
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
                <div
                  className="floating-reactions"
                  aria-live="polite"
                  data-testid="floating-reactions"
                >
                  {reactions.map((r) => (
                    <span key={r.id} className="reaction-toast">
                      {r.emoji} {r.nickname}
                    </span>
                  ))}
                </div>
              )}

              {isRoundOver && room.roundResult && (() => {
                const rr = room.roundResult;
                const rrTarget = rr.targetNumber ?? activeTarget;
                const primarySol = rr.sampleSolution || rr.revealedSolution;
                const isLastRound = room.roundNumber >= room.totalRounds;
                return (
                  <div
                    className={`banner ${rr.outcome === 'won' ? 'banner-success' : 'banner-info'} form-stack`}
                    data-testid="round-result-banner"
                  >
                    <div>
                      {rr.outcome === 'won' ? (
                        <>
                          <strong>{rr.winnerNickname}</strong> solved it in{' '}
                          {((rr.solveTimeMs ?? 0) / 1000).toFixed(1)}s:{' '}
                          <code>
                            {rr.winningExpression} = {rrTarget}
                          </code>
                        </>
                      ) : rr.reason === 'skipped' ? (
                        <>
                          Round skipped by vote. Solution:{' '}
                          <code>
                            {primarySol} = {rrTarget}
                          </code>
                        </>
                      ) : (
                        <>
                          Time&apos;s up! Solution:{' '}
                          <code>
                            {primarySol} = {rrTarget}
                          </code>
                        </>
                      )}
                    </div>
                    {(rr.alternateSolution || rr.solutionCount > 0) && (
                      <div className="lobby-actions">
                        {rr.alternateSolution && (
                          <span
                            className="helper-note"
                            data-testid="alternate-solution"
                          >
                            Another way:{' '}
                            <code>
                              {rr.alternateSolution} = {rrTarget}
                            </code>
                          </span>
                        )}
                        {rr.solutionCount > 0 && (
                          <span
                            className="pill pill-you"
                            data-testid="solution-count"
                          >
                            {rr.solutionCount}{' '}
                            {rr.solutionCount === 1
                              ? 'total solution'
                              : 'total solutions'}
                          </span>
                        )}
                      </div>
                    )}
                    <span className="helper-note">
                      {isLastRound
                        ? `Showing final results in ${nextRoundSec}s…`
                        : `Next round in ${nextRoundSec}s…`}
                    </span>
                  </div>
                );
              })()}

              <div className="cards-row" data-testid="cards-grid">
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
                    >
                      <div className="card-corner">
                        <span className="card-rank">{card.rank}</span>
                        <span className="card-suit">{card.symbol}</span>
                      </div>

                      <div className="card-center-suit" aria-hidden="true">
                        {card.symbol}
                      </div>

                      {card.isFaceCard && (
                        <span
                          className="card-value-pill"
                          data-testid={`face-value-${card.id}`}
                        >
                          ={card.value}
                        </span>
                      )}

                      <div className="card-corner card-corner-bottom">
                        <span className="card-rank">{card.rank}</span>
                        <span className="card-suit">{card.symbol}</span>
                      </div>
                    </button>
                  );
                })}
              </div>

              <div className="command-dock">
                <div className="expr-bar">
                  <div
                    className="expression-box"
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
                              ? tok.value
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
                              <button
                                type="button"
                                data-token-index={idx}
                                className={`expression-token-btn ${tok.type === 'op' ? 'op' : ''}`}
                                disabled={!isPlaying}
                                onClick={(ev) => {
                                  ev.stopPropagation();
                                  if (!isPlaying) return;
                                  const rect =
                                    ev.currentTarget.getBoundingClientRect();
                                  const clickLeft =
                                    ev.clientX < rect.left + rect.width / 2;
                                  setCursorIndex(clickLeft ? idx : idx + 1);
                                }}
                                title="Click left/right side to position cursor"
                              >
                                {text}
                              </button>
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
                        Tap cards &amp; operators (or type on keyboard) to build{' '}
                        {activeTarget}…
                      </span>
                    )}
                  </div>

                  <div className="expr-bar-actions">
                    <button
                      type="button"
                      className="btn-icon"
                      data-testid="undo-btn"
                      disabled={!isPlaying || safeCursorIndex === 0}
                      onClick={handleUndo}
                      title="Undo (Backspace)"
                      aria-label="Undo"
                    >
                      <Icon name="undo" size={15} />
                    </button>
                    <button
                      type="button"
                      className="btn-icon"
                      data-testid="clear-btn"
                      disabled={!isPlaying || tokens.length === 0}
                      onClick={handleClear}
                      title="Clear (Esc)"
                      aria-label="Clear"
                    >
                      <Icon name="trash" size={15} />
                    </button>
                  </div>
                </div>

                {privateFeedback && (
                  <div
                    className="banner banner-error"
                    role="alert"
                    data-testid="private-feedback"
                  >
                    {privateFeedback}
                  </div>
                )}

                <p className="helper-note" data-testid="builder-hint">
                  Use all 4 cards ·{' '}
                  {canSubmit
                    ? `Ready! Press Enter or Submit = ${activeTarget}`
                    : 'Shortcuts: 1–9, 0(10), A/J/Q/K, +-*/, (), Backspace, Esc, Enter'}
                </p>

                <div className="dock-controls">
                  <div className="op-strip">
                    {['+', '-', '*', '/'].map((op) => (
                      <button
                        key={op}
                        type="button"
                        className="op-key"
                        data-testid={`op-${op}`}
                        disabled={!isPlaying}
                        onClick={() => handleTapOp(op)}
                      >
                        {op === '*' ? '×' : op === '/' ? '÷' : op}
                      </button>
                    ))}
                    <button
                      type="button"
                      className="op-key"
                      data-testid="op-("
                      disabled={!isPlaying}
                      onClick={() => handleTapParen('(')}
                    >
                      (
                    </button>
                    <button
                      type="button"
                      className="op-key"
                      data-testid="op-)"
                      disabled={!isPlaying}
                      onClick={() => handleTapParen(')')}
                    >
                      )
                    </button>
                  </div>

                  <button
                    type="button"
                    className="btn btn-primary"
                    data-testid="submit-btn"
                    disabled={!canSubmit || submitting}
                    onClick={handleSubmit}
                  >
                    {submitting ? 'Checking…' : `Submit = ${activeTarget}`}
                  </button>
                </div>
              </div>
            </section>
          </div>
        )}

        {/* ==================== MATCH OVER VIEW ==================== */}
        {room && room.phase === 'match_over' && room.matchResult && (
          <section className="form-stack" data-testid="match-over-view">
            <div className="panel form-stack">
              <div className="panel-header" style={{ marginBottom: 0 }}>
                <h2 className="panel-title" data-testid="match-winner-heading">
                  {room.matchResult.isTie
                    ? `It's a Tie (${room.matchResult.winners
                        .map((w) => w.nickname)
                        .join(' & ')})`
                    : `Winner: ${room.matchResult.winners[0]?.nickname}`}
                </h2>
                <span className="pill pill-host">Match Complete</span>
              </div>

              {room.roundResult && (
                <div className="banner banner-info">
                  Final Round ({room.totalRounds}){' '}
                  {room.roundResult.outcome === 'won'
                    ? `won by ${room.roundResult.winnerNickname} with ${room.roundResult.winningExpression} = ${room.roundResult.targetNumber ?? activeTarget}`
                    : `${room.roundResult.reason === 'skipped' ? 'skipped' : 'timed out'} — solution: ${room.roundResult.sampleSolution || room.roundResult.revealedSolution} = ${room.roundResult.targetNumber ?? activeTarget}`}
                </div>
              )}

              {Array.isArray(room.matchResult.mvpAwards) &&
                room.matchResult.mvpAwards.length > 0 && (
                  <div className="form-stack" data-testid="mvp-awards">
                    <h3 className="panel-title">MVP Awards</h3>
                    <div className="mvp-grid">
                      {room.matchResult.mvpAwards.map((award, idx) => (
                        <div
                          key={award.id || `${award.title || award.award}-${idx}`}
                          className="mvp-item"
                        >
                          <span className="mvp-icon">
                            {award.icon || <Icon name="award" size={18} />}
                          </span>
                          <div>
                            <div className="mvp-title">
                              {award.title || award.award || 'MVP'}
                            </div>
                            <div className="helper-note">
                              <strong>{award.nickname}</strong>
                              {award.detail || award.value
                                ? ` · ${award.detail || award.value}`
                                : ''}
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
            </div>

            <div className="split-layout equal">
              <div className="panel form-stack">
                <h3 className="panel-title">Final Scoreboard</h3>
                <ul className="list-table" data-testid="final-standings">
                  {room.matchResult.standings.map((p, idx) => {
                    const isTop = p.score === room.matchResult.topScore;
                    return (
                      <li
                        key={p.id}
                        className={`list-row ${isTop ? 'winner' : ''}`}
                      >
                        <span className="player-name">
                          <span className="mono">#{idx + 1}</span>
                          <span>{p.nickname}</span>
                          {p.id === me?.id && (
                            <span className="pill pill-you">You</span>
                          )}
                          {p.isHost && (
                            <span className="pill pill-host">Host</span>
                          )}
                          {p.bestStreak >= 2 && (
                            <span className="pill pill-streak">
                              {p.bestStreak} Streak
                            </span>
                          )}
                        </span>
                        <strong>{p.score} pts</strong>
                      </li>
                    );
                  })}
                </ul>
              </div>

              <div className="panel form-stack">
                <h3 className="panel-title">Play Again</h3>
                {isHost ? (
                  <div
                    className="host-settings-box form-stack"
                    data-testid="rematch-options"
                  >
                    <div className="field-label">
                      <span>Round Time Limit</span>
                      <div className="seg-control">
                        {TIME_OPTIONS.map((opt) => (
                          <button
                            key={opt.label}
                            type="button"
                            className={`seg-btn ${rematchDurationMs === opt.value ? 'active' : ''}`}
                            onClick={() => setRematchDurationMs(opt.value)}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>
                    </div>
                    <div className="field-label">
                      <span>Difficulty</span>
                      <div className="seg-control">
                        {DIFFICULTY_OPTIONS.map((opt) => (
                          <button
                            key={opt.value}
                            type="button"
                            className={`seg-btn ${rematchDifficulty === opt.value ? 'active' : ''}`}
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
                        onChange={({
                          targetMode: nextMode,
                          targetNumber: nextNum
                        }) => {
                          setRematchTargetMode(nextMode);
                          setRematchTargetNumber(nextNum);
                        }}
                      />
                    </div>
                  </div>
                ) : (
                  <p
                    className="helper-note"
                    data-testid="play-again-disabled-reason"
                  >
                    Only the host ({hostPlayer?.nickname ?? 'Host'}) can start
                    Play Again.
                  </p>
                )}

                {lobbyError && (
                  <div className="banner banner-error" role="alert">
                    {lobbyError}
                  </div>
                )}

                <div className="lobby-actions">
                  <button
                    type="button"
                    className="btn btn-primary"
                    data-testid="play-again-btn"
                    disabled={!isHost || !connected || busyAction}
                    onClick={handlePlayAgain}
                    style={{ flex: 1 }}
                  >
                    {busyAction ? 'Starting Rematch…' : 'Play Again'}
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
              </div>
            </div>
          </section>
        )}
      </main>

      {/* ==================== NATIVE <dialog> MODALS ==================== */}
      <StudioDialog
        open={showAchievements}
        onClose={() => setShowAchievements(false)}
        title={`Profile & Achievements · Lv. ${levelInfo.level} ${levelInfo.title}`}
        testId="achievements-panel"
      >
        <div className="form-stack">
          <div className="xp-bar" aria-label="Experience progress">
            <div
              className="xp-fill"
              style={{
                width: `${Math.min(100, (levelInfo.currentLevelXp / levelInfo.nextLevelXp) * 100)}%`
              }}
            />
          </div>
          <div className="helper-note">
            {levelInfo.xp} XP ({levelInfo.currentLevelXp}/{levelInfo.nextLevelXp}{' '}
            to next level) · Solved: {stats.roundsSolved} · Matches:{' '}
            {stats.matchesPlayed} · Wins: {stats.matchesWon}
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
                Best:{' '}
                {stats.bestSolveMs
                  ? `${(stats.bestSolveMs / 1000).toFixed(1)}s`
                  : '—'}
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
        </div>
      </StudioDialog>

      <StudioDialog
        open={showThemes}
        onClose={() => setShowThemes(false)}
        title="Table Themes"
        testId="theme-switcher"
      >
        <p className="helper-note">
          Level up by solving rounds and winning matches to unlock new studio
          table themes.
        </p>
        <div className="theme-grid">
          {TABLE_THEMES.map((t) => {
            const unlocked = isThemeUnlocked(t.id, levelInfo.level);
            const swatchColors = {
              paper: 'linear-gradient(135deg, #f4f5f7, #ffffff)',
              felt: 'linear-gradient(135deg, #166534, #072c18)',
              midnight: 'linear-gradient(135deg, #1e293b, #0b1120)',
              gold: 'linear-gradient(135deg, #78350f, #181108)',
              mono: 'linear-gradient(135deg, #27272a, #09090b)'
            };
            return (
              <button
                key={t.id}
                type="button"
                disabled={!unlocked}
                className={`theme-card-btn ${effectiveTheme === t.id ? 'active' : ''} ${!unlocked ? 'locked' : ''}`}
                data-testid={`theme-${t.id}-btn`}
                onClick={() => {
                  if (unlocked) {
                    handleThemeChange(t.id);
                    setShowThemes(false);
                  }
                }}
              >
                <div
                  className="theme-swatch"
                  style={{ background: swatchColors[t.id] }}
                />
                <strong>{t.label}</strong>
                <span className="helper-note">
                  {unlocked
                    ? effectiveTheme === t.id
                      ? 'Active'
                      : 'Unlocked'
                    : `Unlocks at Lv.${t.unlockLevel}`}
                </span>
              </button>
            );
          })}
        </div>
      </StudioDialog>

      <StudioDialog
        open={leaderboardOpen}
        onClose={() => setLeaderboardOpen(false)}
        title="Global & Daily Leaderboards"
        testId="leaderboard-panel"
      >
        <div className="seg-control" role="tablist">
          {[
            { id: 'xp', label: 'Top XP' },
            { id: 'fastest', label: 'Fastest Solve' },
            { id: 'winRate', label: 'Win Rate' },
            { id: 'daily', label: 'Daily Challenge' }
          ].map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={leaderboardTab === tab.id}
              className={`seg-btn ${leaderboardTab === tab.id ? 'active' : ''}`}
              data-testid={`leaderboard-tab-${tab.id}`}
              onClick={() => setLeaderboardTab(tab.id)}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {leaderboardLoading && <p className="helper-note">Loading…</p>}
        {leaderboardError && (
          <div className="banner banner-error">{leaderboardError}</div>
        )}
        {!leaderboardLoading && !leaderboardError && (
          <>
            {leaderboardList.length === 0 ? (
              <p className="helper-note">
                No entries yet. Sign in or complete a Daily Challenge to appear!
              </p>
            ) : (
              <ul className="list-table" data-testid="leaderboard-list">
                {leaderboardList.map((row, idx) => (
                  <li
                    key={row.id || row.sub || `${row.nickname || row.name}-${idx}`}
                    className="list-row"
                  >
                    <span className="player-name">
                      <strong className="mono">#{idx + 1}</strong>
                      <span>{row.nickname || row.name || 'Player'}</span>
                      {row.level != null && (
                        <span className="pill pill-you">Lv. {row.level}</span>
                      )}
                    </span>
                    <span className="helper-note mono">
                      {leaderboardTab === 'xp' && `${row.xp ?? 0} XP`}
                      {leaderboardTab === 'fastest' &&
                        (row.bestSolveMs
                          ? `${(row.bestSolveMs / 1000).toFixed(2)}s`
                          : '—')}
                      {leaderboardTab === 'winRate' &&
                        `${row.winRate ?? 0}% (${row.matchesWon ?? 0}/${row.matchesPlayed ?? 0})`}
                      {leaderboardTab === 'daily' &&
                        `${((row.solveTimeMs ?? 0) / 1000).toFixed(2)}s`}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </StudioDialog>

      <StudioDialog
        open={dailyOpen}
        onClose={() => setDailyOpen(false)}
        title={`Daily Challenge${dailyData?.date ? ` · ${dailyData.date}` : ''}`}
        testId="daily-challenge-panel"
      >
        {dailyLoading && (
          <p className="helper-note">Loading today&apos;s hand…</p>
        )}
        {dailyError && <div className="banner banner-error">{dailyError}</div>}

        {dailyData && (
          <div className="form-stack">
            <div className="table-header-row">
              <span className="pill pill-target" data-testid="daily-target-banner">
                Target: {dailyData.targetNumber ?? 24}
              </span>
              {dailyData.difficulty && (
                <span
                  className="pill pill-you"
                  style={{ textTransform: 'capitalize' }}
                >
                  {dailyData.difficulty}
                </span>
              )}
            </div>

            <div className="cards-row" data-testid="daily-cards-grid">
              {(dailyData.cards || []).map((card) => {
                const isUsed = dailyUsedCardIds.has(card.id);
                return (
                  <button
                    key={card.id}
                    type="button"
                    className={`playing-card ${card.color} ${isUsed ? 'used' : ''}`}
                    data-testid={`daily-card-${card.id}`}
                    disabled={!dailyCanPlay || isUsed}
                    onClick={() => handleDailyTapCard(card)}
                    aria-label={`${card.rank} of ${card.suit}, value ${card.value}${isUsed ? ', used' : ''}`}
                  >
                    <div className="card-corner">
                      <span className="card-rank">{card.rank}</span>
                      <span className="card-suit">{card.symbol}</span>
                    </div>
                    <div className="card-center-suit" aria-hidden="true">
                      {card.symbol}
                    </div>
                    {card.isFaceCard && (
                      <span className="card-value-pill">={card.value}</span>
                    )}
                    <div className="card-corner card-corner-bottom">
                      <span className="card-rank">{card.rank}</span>
                      <span className="card-suit">{card.symbol}</span>
                    </div>
                  </button>
                );
              })}
            </div>

            {dailyData.alreadySolved ? (
              <div className="banner banner-success" data-testid="daily-solved-banner">
                <span>
                  Solved in{' '}
                  {dailyData.solveTimeMs
                    ? `${(dailyData.solveTimeMs / 1000).toFixed(2)}s`
                    : 'record time'}
                  !{' '}
                  {dailyData.solution && (
                    <code>
                      {dailyData.solution} = {dailyData.targetNumber ?? 24}
                    </code>
                  )}
                </span>
              </div>
            ) : (
              <div className="command-dock">
                <div className="expr-bar">
                  <div
                    className="expression-box"
                    data-testid="daily-expression-display"
                  >
                    {dailyTokens.length > 0 ? (
                      <span className="expression-text">
                        {dailyTokens.map((tok, idx) => (
                          <span
                            key={`${idx}-${tok.type}-${tok.cardId || tok.value}`}
                            className={`expression-token-btn ${tok.type === 'op' ? 'op' : ''}`}
                          >
                            {tok.type === 'card'
                              ? String(tok.numericValue)
                              : tok.value}
                          </span>
                        ))}
                      </span>
                    ) : (
                      <span className="expression-placeholder">
                        Tap cards &amp; operators (or type on keyboard) to make{' '}
                        {dailyData.targetNumber ?? 24}…
                      </span>
                    )}
                  </div>

                  <div className="expr-bar-actions">
                    <button
                      type="button"
                      className="btn-icon"
                      disabled={!dailyCanPlay || dailyCursorIndex === 0}
                      onClick={handleDailyUndo}
                      title="Undo (Backspace)"
                      aria-label="Undo"
                    >
                      <Icon name="undo" size={15} />
                    </button>
                    <button
                      type="button"
                      className="btn-icon"
                      disabled={!dailyCanPlay || dailyTokens.length === 0}
                      onClick={handleDailyClear}
                      title="Clear (Esc)"
                      aria-label="Clear"
                    >
                      <Icon name="trash" size={15} />
                    </button>
                  </div>
                </div>

                {dailyFeedback && (
                  <div
                    className="banner banner-error"
                    role="alert"
                    data-testid="daily-feedback"
                  >
                    {dailyFeedback}
                  </div>
                )}

                <div className="dock-controls">
                  <div className="op-strip">
                    {['+', '-', '*', '/', '(', ')'].map((op) => (
                      <button
                        key={op}
                        type="button"
                        className="op-key"
                        disabled={!dailyCanPlay}
                        onClick={() =>
                          op === '(' || op === ')'
                            ? insertDailyToken({ type: 'paren', value: op })
                            : insertDailyToken({ type: 'op', value: op })
                        }
                      >
                        {op === '*' ? '×' : op === '/' ? '÷' : op}
                      </button>
                    ))}
                  </div>
                  <button
                    type="button"
                    className="btn btn-primary"
                    data-testid="daily-submit-btn"
                    disabled={!dailyCanSubmit || dailySubmitting}
                    onClick={handleDailySubmit}
                  >
                    {dailySubmitting ? 'Checking…' : 'Submit'}
                  </button>
                </div>
              </div>
            )}

            {Array.isArray(dailyData.leaderboard) &&
              dailyData.leaderboard.length > 0 && (
                <div className="form-stack">
                  <h3 className="panel-title">Today&apos;s Fastest Solvers</h3>
                  <ul
                    className="list-table"
                    data-testid="daily-leaderboard-list"
                  >
                    {dailyData.leaderboard.map((row, idx) => (
                      <li
                        key={`${row.nickname}-${idx}`}
                        className="list-row"
                      >
                        <span className="player-name">
                          <strong className="mono">#{idx + 1}</strong>
                          <span>{row.nickname}</span>
                        </span>
                        <span className="helper-note mono">
                          {((row.solveTimeMs ?? 0) / 1000).toFixed(2)}s
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
          </div>
        )}
      </StudioDialog>

      <StudioDialog
        open={showFriends}
        onClose={() => setShowFriends(false)}
        title="Friends & Invites"
        testId="friends-panel"
      >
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
              <Icon name={copiedFriendCode ? 'check' : 'copy'} size={15} />
              <span>{copiedFriendCode ? 'Copied' : 'Copy'}</span>
            </button>
          </div>
        )}

        {!googleUser ? (
          <div className="banner banner-info" data-testid="friends-signin-prompt">
            Sign in with Google above to get your Friend Code, add friends, see
            when they&apos;re online, and join or invite them in one click.
          </div>
        ) : (
          <div className="form-stack">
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
                <Icon name="plus" size={15} />
                <span>Add Friend</span>
              </button>
            </form>

            {friendMsg && (
              <div
                className={`banner ${friendMsg.ok ? 'banner-success' : 'banner-error'}`}
                data-testid="friend-msg"
              >
                {friendMsg.text}
              </div>
            )}

            {friendsState?.incomingRequests?.length > 0 && (
              <div className="form-stack">
                <div className="helper-note">
                  Incoming Requests ({friendsState.incomingRequests.length})
                </div>
                <ul className="list-table" data-testid="incoming-friend-requests">
                  {friendsState.incomingRequests.map((req) => (
                    <li key={req.fromSub} className="list-row">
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

            <div className="form-stack">
              <div className="helper-note">
                Your Friends ({friendsState?.friends?.length ?? 0})
              </div>
              {!friendsState?.friends?.length ? (
                <p className="helper-note">
                  No friends yet. Share your Friend Code or enter a friend&apos;s
                  code/email above!
                </p>
              ) : (
                <ul className="list-table" data-testid="friends-list">
                  {friendsState.friends.map((f) => {
                    const canJoinFriend =
                      f.activeRoom && f.activeRoom.roomCode !== room?.roomCode;
                    const canInviteFriend = Boolean(
                      room?.roomCode &&
                        f.online &&
                        f.activeRoom?.roomCode !== room.roomCode
                    );
                    return (
                      <li key={f.sub} className="list-row">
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
                            className={`status-dot ${f.online ? 'online' : 'offline'}`}
                            title={f.online ? 'Online' : 'Offline'}
                            aria-label={f.online ? 'Online' : 'Offline'}
                          />
                          {f.activeRoom && (
                            <span className="helper-note">
                              Room {f.activeRoom.roomCode} (
                              {f.activeRoom.playerCount}/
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
          </div>
        )}
      </StudioDialog>

      <StudioDialog
        open={showTips}
        onClose={() => setShowTips(false)}
        title="Tips & Tricks: Easy to Expert"
        testId="tips-dialog"
      >
        <div className="tips-stack">
          <div className="tip-card">
            <div className="tip-header">
              <span className="pill pill-you">Easy</span>
              <strong>Master the 4 Factor Pairs</strong>
            </div>
            <p className="helper-note">
              Scan for pairs that multiply to 24: <code>4 × 6</code>,{' '}
              <code>3 × 8</code>, <code>2 × 12</code>, or <code>1 × 24</code>.
              Combine two cards to hit one factor and the other two to hit its
              partner—for example, <code>(7 - 3) × (8 - 2) = 4 × 6 = 24</code>.
            </p>
          </div>

          <div className="tip-card">
            <div className="tip-header">
              <span className="pill pill-host">Medium</span>
              <strong>Use Face Cards &amp; Clean Division</strong>
            </div>
            <p className="helper-note">
              Face cards (<code>J=11</code>, <code>Q=12</code>,{' '}
              <code>K=13</code>, <code>A=1</code>) are great anchors: try{' '}
              <code>12 × 2</code>, <code>13 + 11</code>, or shrink a large
              card with division (<code>12 / 3 = 4</code>,{' '}
              <code>10 / 2 = 5</code>). If three cards already make{' '}
              <code>24</code>, use <code>× (a / a)</code> or{' '}
              <code>+ (a - a)</code> when a duplicate exists, or{' '}
              <code>× 1</code> with <code>A</code>.
            </p>
          </div>

          <div className="tip-card">
            <div className="tip-header">
              <span className="pill pill-offline">Hard</span>
              <strong>Overshoot &amp; Divide Back Down</strong>
            </div>
            <p className="helper-note">
              When <code>+ − ×</code> can&apos;t land on 24 directly, multiply
              up to <code>48</code>, <code>72</code>, or <code>96</code> and
              divide by the remaining card: e.g., <code>(6 × 8) / 2 = 24</code>{' '}
              or <code>(9 × 8) / 3 = 24</code>.
            </p>
          </div>

          <div className="tip-card">
            <div className="tip-header">
              <span className="pill pill-host">Expert</span>
              <strong>The Fraction Inversion Trick</strong>
            </div>
            <p className="helper-note">
              Expert hands require non-integer fractions! Pick a card{' '}
              <code>N</code> that divides 24 (<code>2, 3, 4, 6, 8, 12</code>)
              and build <code>N / 24</code> (like <code>1/4</code>,{' '}
              <code>1/3</code>, <code>1/6</code>) from the other three cards,
              then divide <code>N</code> by it:
            </p>
            <ul className="tips-examples">
              <li>
                <code>[1, 3, 4, 6]</code> → <code>6 / (1 - 3 / 4) = 24</code>
              </li>
              <li>
                <code>[3, 3, 8, 8]</code> → <code>8 / (3 - 8 / 3) = 24</code>
              </li>
              <li>
                <code>[1, 4, 5, 6]</code> → <code>4 / (1 - 5 / 6) = 24</code>
              </li>
              <li>
                <code>[1, 5, 5, 5]</code> → <code>(5 - 1 / 5) × 5 = 24</code>
              </li>
            </ul>
          </div>
        </div>
      </StudioDialog>
    </div>
  );
}
