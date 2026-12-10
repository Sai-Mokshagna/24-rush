import { describe, expect, it } from 'vitest';
import {
  RANDOM_TARGETS,
  classifyHandDifficulty,
  dealSolvableHand,
  evaluateSubmission,
  findSolutions,
  getDailyChallenge,
  solve24,
  solveTarget
} from '../game24.js';

function makeCards(specs) {
  const symbols = { spades: '♠', hearts: '♥', clubs: '♣', diamonds: '♦' };
  const values = {
    A: 1,
    2: 2,
    3: 3,
    4: 4,
    5: 5,
    6: 6,
    7: 7,
    8: 8,
    9: 9,
    10: 10,
    J: 11,
    Q: 12,
    K: 13
  };
  return specs.map(([rank, suit]) => ({
    id: `${rank}-${suit}`,
    rank: String(rank),
    suit,
    symbol: symbols[suit],
    value: values[rank],
    isFaceCard: ['A', 'J', 'Q', 'K'].includes(String(rank))
  }));
}

describe('game24 exact arithmetic and validation', () => {
  it('accepts exact fraction solutions like 6 / (1 - 3 / 4) and 8 / (3 - 8 / 3)', () => {
    const hand1 = makeCards([
      ['A', 'spades'],
      ['3', 'hearts'],
      ['4', 'clubs'],
      ['6', 'diamonds']
    ]);
    expect(evaluateSubmission('6 / (1 - 3 / 4)', hand1)).toEqual({
      ok: true,
      formattedValue: '24'
    });

    const hand2 = makeCards([
      ['8', 'spades'],
      ['3', 'hearts'],
      ['8', 'clubs'],
      ['3', 'diamonds']
    ]);
    expect(evaluateSubmission('8 / (3 - 8 / 3)', hand2)).toEqual({
      ok: true,
      formattedValue: '24'
    });
  });

  it('supports face cards J=11, Q=12, K=13, A=1', () => {
    const hand = makeCards([
      ['A', 'spades'],
      ['J', 'hearts'],
      ['Q', 'clubs'],
      ['K', 'diamonds']
    ]);
    // 13 + 12 - 11 + 10? No, 12 + 11 + 1^... wait: 12 * (13 - 11) * 1 = 24
    expect(evaluateSubmission('12 * (13 - 11) * 1', hand)).toEqual({
      ok: true,
      formattedValue: '24'
    });
  });

  it('rejects wrong answers, reused cards, extra numbers, joined digits, and division by zero', () => {
    const hand = makeCards([
      ['A', 'spades'],
      ['3', 'hearts'],
      ['4', 'clubs'],
      ['6', 'diamonds']
    ]);

    const wrong = evaluateSubmission('1 + 3 + 4 + 6', hand);
    expect(wrong.ok).toBe(false);
    expect(wrong.error).toContain('14');

    const reused = evaluateSubmission('6 + 6 + 6 + 6', hand);
    expect(reused.ok).toBe(false);
    expect(reused.error.toLowerCase()).toContain('reused');

    const extra = evaluateSubmission('24 + 1 - 1', hand);
    expect(extra.ok).toBe(false);
    expect(extra.error).toContain('24');

    const joinedDigits = evaluateSubmission('13 + 4 + 6 + 1', hand);
    expect(joinedDigits.ok).toBe(false);
    expect(joinedDigits.error).toContain('13');

    const spacedJoin = evaluateSubmission('1 3 + 4 + 6', hand);
    expect(spacedJoin.ok).toBe(false);

    const divZero = evaluateSubmission('6 / (4 - 3 - 1)', hand);
    expect(divZero.ok).toBe(false);
    expect(divZero.error.toLowerCase()).toContain('zero');

    const missingCard = evaluateSubmission('6 * 4 * 1', hand);
    expect(missingCard.ok).toBe(false);
    expect(missingCard.error).toContain('3/4');

    const reusedId = evaluateSubmission('6 / (1 - 3 / 4)', hand, [
      '6-diamonds',
      '6-diamonds',
      '3-hearts',
      '4-clubs'
    ]);
    expect(reusedId.ok).toBe(false);
  });

  it('solve24 detects unsolvable hands and dealSolvableHand always deals solvable hands', () => {
    expect(solve24([1, 1, 1, 1])).toBeNull();
    expect(solve24([1, 3, 4, 6])).not.toBeNull();

    for (let i = 0; i < 40; i += 1) {
      const { cards, sampleSolution } = dealSolvableHand();
      expect(cards).toHaveLength(4);
      expect(new Set(cards.map((c) => c.id)).size).toBe(4);
      expect(evaluateSubmission(sampleSolution, cards)).toEqual({
        ok: true,
        formattedValue: '24'
      });
    }
  });

  it('classifies and deals easy, medium, hard, and expert hands accurately', () => {
    expect(classifyHandDifficulty([1, 3, 4, 6])).toBe('expert');
    expect(classifyHandDifficulty([3, 3, 8, 8])).toBe('expert');
    expect(classifyHandDifficulty([2, 6, 6, 10])).toBe('medium');
    expect(classifyHandDifficulty([2, 3, 4, 1])).toBe('easy');

    for (const difficulty of ['easy', 'medium', 'hard', 'expert']) {
      const { cards, sampleSolution } = dealSolvableHand({ difficulty });
      expect(classifyHandDifficulty(cards.map((c) => c.value))).toBe(difficulty);
      expect(evaluateSubmission(sampleSolution, cards).ok).toBe(true);
    }
  });

  it('supports custom target numbers (12, 36) in solveTarget, evaluateSubmission, and dealSolvableHand', () => {
    expect(RANDOM_TARGETS).toContain(12);
    expect(RANDOM_TARGETS).toContain(24);
    expect(RANDOM_TARGETS).toContain(36);

    const hand12 = makeCards([
      ['A', 'spades'],
      ['2', 'hearts'],
      ['3', 'clubs'],
      ['4', 'diamonds']
    ]);
    const sol12 = solveTarget(hand12, 12);
    expect(sol12).not.toBeNull();
    expect(evaluateSubmission('1 + 2 + 3 + 4', hand12, null, 12).ok).toBe(false);
    expect(evaluateSubmission('3 * 4 * (2 - 1)', hand12, null, 12)).toEqual({
      ok: true,
      formattedValue: '12'
    });

    const hand36 = makeCards([
      ['2', 'spades'],
      ['3', 'hearts'],
      ['6', 'clubs'],
      ['6', 'diamonds']
    ]);
    expect(solveTarget(hand36, 36)).not.toBeNull();
    expect(evaluateSubmission('6 * 6 * (3 - 2)', hand36, null, 36)).toEqual({
      ok: true,
      formattedValue: '36'
    });

    for (const target of [12, 36]) {
      const dealt = dealSolvableHand({ difficulty: 'all', target });
      expect(dealt.cards).toHaveLength(4);
      expect(evaluateSubmission(dealt.sampleSolution, dealt.cards, null, target)).toEqual({
        ok: true,
        formattedValue: String(target)
      });

      const expertDealt = dealSolvableHand({ difficulty: 'expert', target });
      expect(expertDealt.cards).toHaveLength(4);
      expect(
        evaluateSubmission(expertDealt.sampleSolution, expertDealt.cards, null, target).ok
      ).toBe(true);
    }
  });

  it('findSolutions returns distinct normalized solutions capped by maxCount', () => {
    const hand = makeCards([
      ['2', 'spades'],
      ['3', 'hearts'],
      ['4', 'clubs'],
      ['6', 'diamonds']
    ]);
    const res = findSolutions(hand, 24, 3);
    expect(res.solutions.length).toBeGreaterThan(0);
    expect(res.solutions.length).toBeLessThanOrEqual(3);
    expect(res.totalFound).toBeGreaterThanOrEqual(res.solutions.length);
    expect(new Set(res.solutions).size).toBe(res.solutions.length);
    for (const sol of res.solutions) {
      expect(evaluateSubmission(sol, hand, null, 24).ok).toBe(true);
    }

    const unsolvable = findSolutions([1, 1, 1, 1], 24, 5);
    expect(unsolvable).toEqual({ solutions: [], totalFound: 0 });
  });

  it('getDailyChallenge is deterministic per date and returns a valid 24 challenge', () => {
    const dayA1 = getDailyChallenge('2026-12-10');
    const dayA2 = getDailyChallenge('2026-12-10');
    const dayB = getDailyChallenge('2026-12-11');

    expect(dayA1).toEqual(dayA2);
    expect(dayA1.date).toBe('2026-12-10');
    expect(dayA1.targetNumber).toBe(24);
    expect(dayA1.cards).toHaveLength(4);
    expect(dayA1.solutionCount).toBeGreaterThanOrEqual(1);
    expect(evaluateSubmission(dayA1.sampleSolution, dayA1.cards, null, 24).ok).toBe(true);
    if (dayA1.alternateSolution) {
      expect(dayA1.alternateSolution).not.toBe(dayA1.sampleSolution);
      expect(evaluateSubmission(dayA1.alternateSolution, dayA1.cards, null, 24).ok).toBe(true);
    }
    expect(dayB.cards.map((c) => c.id)).not.toEqual(dayA1.cards.map((c) => c.id));
  });
});
