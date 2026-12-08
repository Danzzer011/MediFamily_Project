import { describe, expect, it } from '@jest/globals';

import { isPositiveFiniteNumber, isPositiveWholeNumber, parsePositiveNumber, parsePositiveWholeNumber, POSTGRES_INTEGER_MAX } from './numbers';

describe('parsePositiveNumber', () => {
  it('reads plain numbers, with a dot or a comma', () => {
    expect(parsePositiveNumber('130')).toBe(130);
    expect(parsePositiveNumber(' 72.5 ')).toBe(72.5);
    expect(parsePositiveNumber('6,1')).toBe(6.1);
  });

  it('rejects hex, exponent, signed, zero, infinite and empty input', () => {
    for (const text of ['0x10', '1e3', '-5', '+5', '0', '0.0', 'Infinity', '', ' ', '12abc', '1,2,3', '.5']) {
      expect(parsePositiveNumber(text)).toBeNull();
    }
  });
});

describe('parsePositiveWholeNumber (blood pressure)', () => {
  it('reads plain whole numbers', () => {
    expect(parsePositiveWholeNumber('130')).toBe(130);
    expect(parsePositiveWholeNumber(' 85 ')).toBe(85);
    expect(parsePositiveWholeNumber('0130')).toBe(130);
  });

  it('has no digit-count limit: it accepts whole numbers up to the PostgreSQL integer limit', () => {
    expect(parsePositiveWholeNumber('1234567')).toBe(1234567); // 7 digits, refused by the old 6-digit rule
    expect(parsePositiveWholeNumber('2147483647')).toBe(POSTGRES_INTEGER_MAX);
  });

  it('rejects whole numbers too large for a PostgreSQL integer', () => {
    expect(parsePositiveWholeNumber('2147483648')).toBeNull();
    expect(parsePositiveWholeNumber('99999999999999999999')).toBeNull();
  });

  it('rejects decimals, zero, signs, non-numbers, non-finite and empty input', () => {
    for (const text of ['120.5', '120,5', '120.0', '0', '00', '-80', '+80', 'abc', '12abc', 'NaN', 'Infinity', '1e3', '0x10', '', ' ']) {
      expect(parsePositiveWholeNumber(text)).toBeNull();
    }
  });
});

describe('isPositiveWholeNumber and isPositiveFiniteNumber', () => {
  it('accepts whole numbers above zero only', () => {
    expect(isPositiveWholeNumber(130)).toBe(true);
    expect(isPositiveWholeNumber(POSTGRES_INTEGER_MAX)).toBe(true);
    for (const value of [120.5, 0, -1, Number.NaN, Number.POSITIVE_INFINITY, '130', null, undefined, POSTGRES_INTEGER_MAX + 1, Number.MAX_SAFE_INTEGER]) {
      expect(isPositiveWholeNumber(value)).toBe(false);
    }
  });

  it('accepts finite numbers above zero, decimals included', () => {
    expect(isPositiveFiniteNumber(6.1)).toBe(true);
    expect(isPositiveFiniteNumber(82)).toBe(true);
    for (const value of [0, -2.5, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, '6.1', null]) {
      expect(isPositiveFiniteNumber(value)).toBe(false);
    }
  });
});
