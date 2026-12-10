import { describe, expect, it } from 'vitest';
import {
  classifyHandDifficulty,
  dealSolvableHand,
  evaluateSubmission,
  solve24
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
});
