const SUITS = [
  { key: 'spades', symbol: '♠', color: 'black' },
  { key: 'hearts', symbol: '♥', color: 'red' },
  { key: 'clubs', symbol: '♣', color: 'black' },
  { key: 'diamonds', symbol: '♦', color: 'red' }
];

const RANKS = [
  { rank: 'A', value: 1, isFaceCard: true },
  { rank: '2', value: 2, isFaceCard: false },
  { rank: '3', value: 3, isFaceCard: false },
  { rank: '4', value: 4, isFaceCard: false },
  { rank: '5', value: 5, isFaceCard: false },
  { rank: '6', value: 6, isFaceCard: false },
  { rank: '7', value: 7, isFaceCard: false },
  { rank: '8', value: 8, isFaceCard: false },
  { rank: '9', value: 9, isFaceCard: false },
  { rank: '10', value: 10, isFaceCard: false },
  { rank: 'J', value: 11, isFaceCard: true },
  { rank: 'Q', value: 12, isFaceCard: true },
  { rank: 'K', value: 13, isFaceCard: true }
];

export class DivisionByZeroError extends Error {
  constructor() {
    super('Division by zero is not allowed');
    this.name = 'DivisionByZeroError';
  }
}

function gcd(a, b) {
  let x = a < 0n ? -a : a;
  let y = b < 0n ? -b : b;
  while (y !== 0n) {
    const t = x % y;
    x = y;
    y = t;
  }
  return x;
}

export function frac(numerator, denominator = 1n) {
  let n = BigInt(numerator);
  let d = BigInt(denominator);
  if (d === 0n) {
    throw new DivisionByZeroError();
  }
  if (d < 0n) {
    n = -n;
    d = -d;
  }
  if (n === 0n) {
    return { n: 0n, d: 1n };
  }
  const g = gcd(n, d);
  return { n: n / g, d: d / g };
}

export function addFrac(a, b) {
  return frac(a.n * b.d + b.n * a.d, a.d * b.d);
}

export function subFrac(a, b) {
  return frac(a.n * b.d - b.n * a.d, a.d * b.d);
}

export function mulFrac(a, b) {
  return frac(a.n * b.n, a.d * b.d);
}

export function divFrac(a, b) {
  if (b.n === 0n) {
    throw new DivisionByZeroError();
  }
  return frac(a.n * b.d, a.d * b.n);
}

export const RANDOM_TARGETS = [12, 16, 18, 20, 24, 28, 30, 32, 36, 48];

export function isEqual24(f) {
  return f.n === 24n && f.d === 1n;
}

export function isEqualTarget(f, target = 24) {
  return f.n === BigInt(target) && f.d === 1n;
}

export function formatFrac(f) {
  if (f.d === 1n) {
    return f.n.toString();
  }
  return `${f.n}/${f.d}`;
}

export function createDeck() {
  const deck = [];
  for (const suit of SUITS) {
    for (const r of RANKS) {
      deck.push({
        id: `${r.rank}-${suit.key}`,
        rank: r.rank,
        suit: suit.key,
        symbol: suit.symbol,
        color: suit.color,
        value: r.value,
        isFaceCard: r.isFaceCard
      });
    }
  }
  return deck;
}

function wrapIfNeeded(node, parentPrec, isRightOperand, op) {
  if (node.prec === 3) {
    return node.expr;
  }
  const needParens =
    node.prec < parentPrec ||
    (isRightOperand && node.prec === parentPrec && (op === '-' || op === '/'));
  return needParens ? `(${node.expr})` : node.expr;
}

function combineExpr(left, right, op, value) {
  const prec = op === '+' || op === '-' ? 1 : 2;
  const leftStr = wrapIfNeeded(left, prec, false, op);
  const rightStr = wrapIfNeeded(right, prec, true, op);
  return {
    value,
    prec,
    expr: `${leftStr} ${op} ${rightStr}`
  };
}

export const DIFFICULTIES = ['all', 'easy', 'medium', 'hard', 'expert'];

const EXPERT_FRACTION_FALLBACKS = [
  [1, 3, 4, 6],
  [3, 3, 8, 8],
  [1, 5, 5, 5],
  [1, 4, 5, 6],
  [2, 3, 5, 12],
  [2, 7, 7, 10],
  [4, 4, 7, 7],
  [1, 6, 6, 8]
];

function extractValues(cardsOrValues) {
  return cardsOrValues.map((c) =>
    typeof c === 'object' && c !== null ? c.value : c
  );
}

/**
 * Finds one valid expression for the given array of cards or integer values
 * that evaluates to `target`, or returns null if unsolvable.
 */
export function solveTarget(
  cardsOrValues,
  target = 24,
  { allowDivision = true, integerOnly = false } = {}
) {
  const values = extractValues(cardsOrValues);
  const targetBig = BigInt(target);
  const initial = values.map((v) => ({
    value: frac(v, 1n),
    prec: 3,
    expr: String(v)
  }));

  function search(items) {
    if (items.length === 1) {
      return items[0].value.n === targetBig && items[0].value.d === 1n
        ? items[0].expr
        : null;
    }

    for (let i = 0; i < items.length; i += 1) {
      for (let j = i + 1; j < items.length; j += 1) {
        const a = items[i];
        const b = items[j];
        const rest = items.filter((_, idx) => idx !== i && idx !== j);

        const candidates = [
          combineExpr(a, b, '+', addFrac(a.value, b.value)),
          combineExpr(a, b, '*', mulFrac(a.value, b.value)),
          combineExpr(a, b, '-', subFrac(a.value, b.value)),
          combineExpr(b, a, '-', subFrac(b.value, a.value))
        ];

        if (allowDivision) {
          if (b.value.n !== 0n) {
            const q1 = divFrac(a.value, b.value);
            if (!integerOnly || q1.d === 1n) {
              candidates.push(combineExpr(a, b, '/', q1));
            }
          }
          if (a.value.n !== 0n) {
            const q2 = divFrac(b.value, a.value);
            if (!integerOnly || q2.d === 1n) {
              candidates.push(combineExpr(b, a, '/', q2));
            }
          }
        }

        for (const next of candidates) {
          const found = search([...rest, next]);
          if (found) {
            return found;
          }
        }
      }
    }

    return null;
  }

  return search(initial);
}

/**
 * Finds one valid 24 expression for the given array of integer card values,
 * or returns null if unsolvable.
 */
export function solve24(cardsOrValues, options = {}) {
  return solveTarget(cardsOrValues, 24, options);
}

/**
 * Finds distinct normalized expression strings that evaluate to `target`
 * using all cards once.
 */
export function findSolutions(cardsOrValues, target = 24, maxCount = 5) {
  const values = extractValues(cardsOrValues);
  const targetBig = BigInt(target);
  const initial = values.map((v) => ({
    value: frac(v, 1n),
    prec: 3,
    expr: String(v)
  }));
  const distinct = new Set();
  const cap = Math.max(maxCount, 50);

  function search(items) {
    if (distinct.size >= cap) {
      return;
    }
    if (items.length === 1) {
      if (items[0].value.n === targetBig && items[0].value.d === 1n) {
        distinct.add(items[0].expr);
      }
      return;
    }

    for (let i = 0; i < items.length; i += 1) {
      for (let j = i + 1; j < items.length; j += 1) {
        const a = items[i];
        const b = items[j];
        const rest = items.filter((_, idx) => idx !== i && idx !== j);

        const candidates = [
          combineExpr(a, b, '+', addFrac(a.value, b.value)),
          combineExpr(a, b, '*', mulFrac(a.value, b.value)),
          combineExpr(a, b, '-', subFrac(a.value, b.value)),
          combineExpr(b, a, '-', subFrac(b.value, a.value))
        ];

        if (b.value.n !== 0n) {
          candidates.push(combineExpr(a, b, '/', divFrac(a.value, b.value)));
        }
        if (a.value.n !== 0n) {
          candidates.push(combineExpr(b, a, '/', divFrac(b.value, a.value)));
        }

        for (const next of candidates) {
          search([...rest, next]);
          if (distinct.size >= cap) {
            return;
          }
        }
      }
    }
  }

  search(initial);
  const all = [...distinct];
  return {
    solutions: all.slice(0, maxCount),
    totalFound: all.length
  };
}

/**
 * Classifies a 4-card hand into 'easy', 'medium', 'hard', or 'expert'
 * (or returns null if unsolvable for `target`).
 */
export function classifyHandDifficulty(cardsOrValues, target = 24) {
  const values = extractValues(cardsOrValues);
  const anySol = solveTarget(values, target);
  if (!anySol) {
    return null;
  }
  const intOnlySol = solveTarget(values, target, { integerOnly: true });
  if (!intOnlySol) {
    return 'expert';
  }
  const noDivSol = solveTarget(values, target, { allowDivision: false });
  if (!noDivSol) {
    return 'hard';
  }
  const hasFaceOrTen = values.some((v) => v >= 10);
  return hasFaceOrTen ? 'medium' : 'easy';
}

/**
 * Deals 4 distinct playing cards from a standard 52-card deck that have at least one valid solution
 * for `target` matching the requested difficulty ('all', 'easy', 'medium', 'hard', 'expert').
 */
export function dealSolvableHand(optionsOrRng = {}, maybeTarget = 24) {
  let rng = Math.random;
  let difficulty = 'all';
  let target = 24;

  if (typeof optionsOrRng === 'function') {
    rng = optionsOrRng;
    target = maybeTarget;
  } else if (typeof optionsOrRng === 'string') {
    difficulty = DIFFICULTIES.includes(optionsOrRng) ? optionsOrRng : 'all';
    target = maybeTarget;
  } else if (optionsOrRng && typeof optionsOrRng === 'object') {
    rng = optionsOrRng.rng ?? Math.random;
    difficulty = DIFFICULTIES.includes(optionsOrRng.difficulty)
      ? optionsOrRng.difficulty
      : 'all';
    target = optionsOrRng.target ?? maybeTarget;
  }

  const deck = createDeck();
  const maxAttempts = difficulty === 'expert' ? 300 : 500;
  let firstSolvableFallback = null;

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const copy = [...deck];
    for (let i = copy.length - 1; i > copy.length - 5; i -= 1) {
      const j = Math.floor(rng() * (i + 1));
      [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    const cards = copy.slice(copy.length - 4);
    const values = cards.map((c) => c.value);

    if (difficulty === 'all') {
      const sampleSolution = solveTarget(values, target);
      if (sampleSolution) {
        return { cards, sampleSolution };
      }
      continue;
    }

    const handDifficulty = classifyHandDifficulty(values, target);
    if (handDifficulty === difficulty) {
      const sampleSolution = solveTarget(values, target);
      return { cards, sampleSolution };
    }
    if (handDifficulty !== null && !firstSolvableFallback) {
      const sampleSolution = solveTarget(values, target);
      if (sampleSolution) {
        firstSolvableFallback = { cards, sampleSolution };
      }
    }
  }

  if (target === 24 && difficulty === 'expert') {
    const picked =
      EXPERT_FRACTION_FALLBACKS[
        Math.floor(rng() * EXPERT_FRACTION_FALLBACKS.length)
      ];
    const usedIds = new Set();
    const cards = picked.map((val) => {
      const candidates = deck.filter((c) => c.value === val && !usedIds.has(c.id));
      const card = candidates[Math.floor(rng() * candidates.length)];
      usedIds.add(card.id);
      return card;
    });
    const sampleSolution = solveTarget(cards, 24);
    return { cards, sampleSolution };
  }

  if (firstSolvableFallback) {
    return firstSolvableFallback;
  }

  if (difficulty !== 'all') {
    for (let attempt = 0; attempt < 1000; attempt += 1) {
      const copy = [...deck];
      for (let i = copy.length - 1; i > copy.length - 5; i -= 1) {
        const j = Math.floor(rng() * (i + 1));
        [copy[i], copy[j]] = [copy[j], copy[i]];
      }
      const cards = copy.slice(copy.length - 4);
      const sampleSolution = solveTarget(cards, target);
      if (sampleSolution) {
        return { cards, sampleSolution };
      }
    }
  }

  throw new Error(`Failed to deal a solvable ${difficulty} hand for target ${target}`);
}

function createSeededRng(seedStr) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < seedStr.length; i += 1) {
    h ^= seedStr.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  let state = h >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Returns a deterministic daily 24 challenge for the given YYYY-MM-DD date string.
 */
export function getDailyChallenge(dateStr = new Date().toISOString().slice(0, 10)) {
  const rng = createSeededRng(String(dateStr));
  const { cards, sampleSolution } = dealSolvableHand({ rng, target: 24 });
  const difficulty = classifyHandDifficulty(cards, 24);
  const { solutions, totalFound } = findSolutions(cards, 24, 5);
  return {
    date: dateStr,
    cards,
    targetNumber: 24,
    difficulty,
    sampleSolution: solutions[0] ?? sampleSolution,
    alternateSolution: solutions[1] ?? null,
    solutionCount: totalFound
  };
}

function tokenizeExpression(input) {
  const tokens = [];
  let i = 0;

  while (i < input.length) {
    const ch = input[i];
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }
    if (ch >= '0' && ch <= '9') {
      let end = i;
      while (end < input.length && input[end] >= '0' && input[end] <= '9') {
        end += 1;
      }
      const raw = input.slice(i, end);
      tokens.push({ type: 'num', value: Number(raw), raw });
      i = end;
      continue;
    }
    if (ch === '+' || ch === '-' || ch === '*' || ch === '/') {
      tokens.push({ type: 'op', value: ch });
      i += 1;
      continue;
    }
    if (ch === '(' || ch === ')') {
      tokens.push({ type: 'paren', value: ch });
      i += 1;
      continue;
    }
    throw new Error(`Invalid character "${ch}" — only card numbers, + - * / and parentheses are allowed`);
  }

  return tokens;
}

function parseAST(tokens) {
  let pos = 0;
  const usedNumbers = [];

  function peek() {
    return tokens[pos] ?? null;
  }

  function consume() {
    const tok = tokens[pos];
    pos += 1;
    return tok;
  }

  function parseExpr() {
    let left = parseTerm();
    while (peek()?.type === 'op' && (peek().value === '+' || peek().value === '-')) {
      const op = consume().value;
      const right = parseTerm();
      left = { kind: 'bin', op, left, right };
    }
    return left;
  }

  function parseTerm() {
    let left = parseFactor();
    while (peek()?.type === 'op' && (peek().value === '*' || peek().value === '/')) {
      const op = consume().value;
      const right = parseFactor();
      left = { kind: 'bin', op, left, right };
    }
    return left;
  }

  function parseFactor() {
    const tok = peek();
    if (!tok) {
      throw new Error('Incomplete expression');
    }
    if (tok.type === 'num') {
      consume();
      usedNumbers.push(tok.value);
      return { kind: 'num', value: frac(tok.value, 1n) };
    }
    if (tok.type === 'paren' && tok.value === '(') {
      consume();
      if (peek()?.type === 'paren' && peek().value === ')') {
        throw new Error('Empty parentheses are not allowed');
      }
      const expr = parseExpr();
      const close = peek();
      if (!close || close.type !== 'paren' || close.value !== ')') {
        throw new Error('Missing closing parenthesis');
      }
      consume();
      return expr;
    }
    if (tok.type === 'op') {
      throw new Error(`Unexpected operator "${tok.value}"`);
    }
    throw new Error(`Unexpected token "${tok.value}"`);
  }

  if (tokens.length === 0) {
    throw new Error('Enter an expression using all 4 cards');
  }

  const ast = parseExpr();
  if (pos < tokens.length) {
    const leftover = tokens[pos];
    if (leftover.type === 'num') {
      throw new Error('Missing operator between numbers (joined digits are not allowed)');
    }
    throw new Error(`Unexpected "${leftover.value}" in expression`);
  }

  return { ast, usedNumbers };
}

function evalAST(node) {
  if (node.kind === 'num') {
    return node.value;
  }
  const left = evalAST(node.left);
  const right = evalAST(node.right);
  switch (node.op) {
    case '+':
      return addFrac(left, right);
    case '-':
      return subFrac(left, right);
    case '*':
      return mulFrac(left, right);
    case '/':
      return divFrac(left, right);
    default:
      throw new Error(`Unknown operator "${node.op}"`);
  }
}

/**
 * Validates a player's expression against the 4 dealt cards using exact fraction math.
 * Returns { ok: true, formattedValue: '24' } or { ok: false, error: string }.
 */
export function evaluateSubmission(
  expression,
  cards,
  usedCardIds = null,
  target = 24
) {
  let resolvedUsedCardIds = usedCardIds;
  let resolvedTarget = target;
  if (typeof usedCardIds === 'number') {
    resolvedTarget = usedCardIds;
    resolvedUsedCardIds = null;
  }

  if (typeof expression !== 'string') {
    return { ok: false, error: 'Expression must be a string' };
  }
  const trimmed = expression.trim();
  if (!trimmed) {
    return { ok: false, error: 'Build an expression using all 4 cards first' };
  }
  if (trimmed.length > 200) {
    return { ok: false, error: 'Expression is too long' };
  }

  if (Array.isArray(resolvedUsedCardIds)) {
    const expectedIds = new Set(cards.map((c) => c.id));
    const seenIds = new Set();
    for (const id of resolvedUsedCardIds) {
      if (!expectedIds.has(id)) {
        return { ok: false, error: 'Invalid card reference' };
      }
      if (seenIds.has(id)) {
        return { ok: false, error: 'Each card can only be used once' };
      }
      seenIds.add(id);
    }
    if (seenIds.size !== 4) {
      return { ok: false, error: `Use all 4 cards (${seenIds.size}/4 used)` };
    }
  }

  let tokens;
  let parsed;
  try {
    tokens = tokenizeExpression(trimmed);
    parsed = parseAST(tokens);
  } catch (err) {
    return { ok: false, error: err.message };
  }

  const dealtCounts = new Map();
  for (const card of cards) {
    dealtCounts.set(card.value, (dealtCounts.get(card.value) ?? 0) + 1);
  }
  const remaining = new Map(dealtCounts);

  for (const num of parsed.usedNumbers) {
    const available = remaining.get(num) ?? 0;
    if (available > 0) {
      remaining.set(num, available - 1);
    } else if (dealtCounts.has(num)) {
      return {
        ok: false,
        error: `Card value ${num} was reused — each card can only be used once`
      };
    } else {
      return {
        ok: false,
        error: `Number ${num} is not in the dealt cards (extra numbers and joined digits are not allowed)`
      };
    }
  }

  const unusedCount = [...remaining.values()].reduce((sum, count) => sum + count, 0);
  if (unusedCount > 0) {
    return {
      ok: false,
      error: `Must use all 4 cards once (${4 - unusedCount}/4 used)`
    };
  }

  let result;
  try {
    result = evalAST(parsed.ast);
  } catch (err) {
    return { ok: false, error: err.message };
  }

  const targetNum = Number(resolvedTarget);
  if (!isEqualTarget(result, targetNum)) {
    return {
      ok: false,
      error: `Your expression equals ${formatFrac(result)}, not ${targetNum}`
    };
  }

  return { ok: true, formattedValue: String(targetNum) };
}
