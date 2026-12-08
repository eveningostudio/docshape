import { describe, expect, test } from 'vitest';
import { sameValue, scoreFields } from './score.js';

describe('sameValue', () => {
  test.each([
    [10, 10.004, true],
    [10, 10.02, false],
    ['Rossi  Srl ', 'rossi srl', true],
    ['Rossi Srl', 'Rossi Spa', false],
    [null, null, true],
    [null, '', false],
    ['10', 10, false],
    [true, true, true],
  ])('%j vs %j -> %s', (a, b, expected) => {
    expect(sameValue(a, b)).toBe(expected);
  });
});

describe('scoreFields', () => {
  test('counts leaves, including nulls, through objects and arrays', () => {
    const expected = {
      number: 'A1',
      buyer: { name: 'X', vatId: null },
      lines: [{ amount: 1 }, { amount: 2 }],
    };
    expect(scoreFields(expected, structuredClone(expected))).toEqual({
      total: 5,
      matched: 5,
      mismatches: [],
    });
  });

  test('reports mismatches with their path', () => {
    const score = scoreFields(
      {
        number: 'A1',
        buyer: { vatId: null },
        lines: [{ amount: 1 }, { amount: 2 }],
      },
      { number: 'A1', buyer: { vatId: 'IT1' }, lines: [{ amount: 1 }] },
    );
    expect(score.total).toBe(4);
    expect(score.mismatches).toEqual([
      { path: 'buyer.vatId', expected: null, actual: 'IT1' },
      { path: 'lines[1].amount', expected: 2, actual: undefined },
    ]);
  });

  test('penalises extra array items and missing objects', () => {
    expect(
      scoreFields({ lines: [{ a: 1 }] }, { lines: [{ a: 1 }, { a: 2 }] })
        .mismatches,
    ).toEqual([{ path: 'lines.length', expected: 1, actual: 2 }]);
    expect(scoreFields({ buyer: { name: 'X' } }, { buyer: null }).matched).toBe(
      0,
    );
  });
});
