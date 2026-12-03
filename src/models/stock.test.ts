import { describe, expect, test } from '@jest/globals';

import { needsRefill } from './Medication';
import { parseStockAmount, refillStatus, stepQuantity, stockSummary, validateStockForm } from './stock';

// Synthetic stock values only.
const stock = (remainingQuantity: number | null, refillThreshold: number | null, stockUnit: string | null = 'tablets') => ({
  remainingQuantity,
  refillThreshold,
  stockUnit,
});

describe('FR06 refill alert (refillStatus / needsRefill)', () => {
  test.each([
    ['below the threshold', 5, 10, 'refill_needed', true],
    ['equal to the threshold', 10, 10, 'refill_needed', true],
    ['zero left', 0, 10, 'refill_needed', true],
    ['just above the threshold', 10.5, 10, 'in_stock', false],
    ['well above the threshold', 30, 10, 'in_stock', false],
    ['fractional amounts at the boundary', 2.25, 2.25, 'refill_needed', true],
  ])('%s: quantity %p, threshold %p -> %s', (_label, quantity, threshold, expected, alert) => {
    expect(refillStatus(stock(quantity, threshold))).toBe(expected);
    expect(needsRefill(stock(quantity, threshold))).toBe(alert);
  });

  test.each([
    ['quantity unknown', stock(null, 10)],
    ['threshold unknown', stock(5, null)],
    ['unit unknown', stock(5, 10, null)],
    ['nothing recorded', stock(null, null, null)],
    ['non-finite quantity', stock(Number.NaN, 10)],
    ['infinite threshold', stock(5, Number.POSITIVE_INFINITY)],
  ])('%s -> not recorded, and never shows an alert', (_label, value) => {
    expect(refillStatus(value)).toBe('not_recorded');
    expect(needsRefill(value)).toBe(false);
    expect(stockSummary(value)).toBe('Not recorded');
  });

  test('the alert clears as soon as the saved quantity rises above the threshold', () => {
    const before = stock(7, 7);
    const after = { ...before, remainingQuantity: 37 };
    expect(needsRefill(before)).toBe(true);
    expect(needsRefill(after)).toBe(false);
  });
});

describe('FR06 stock amounts and the Update stock form', () => {
  test.each([['30', 30], ['12.5', 12.5], ['0,25', 0.25], ['0', 0], [' 7 ', 7]])('accepts %p as %p', (text, value) => {
    expect(parseStockAmount(text, 'quantity', 'tablets')).toEqual({ value, error: null });
  });

  test.each(['-1', '1e3', 'Infinity', 'NaN', '0x10', '12.345', 'abc', '3 tablets', '1000001'])('rejects %p', (text) => {
    expect(parseStockAmount(text, 'quantity', 'mL').value).toBeNull();
  });

  test('whole-number units reject fractions, but tablets and mL accept them', () => {
    expect(parseStockAmount('1.5', 'quantity', 'capsules').value).toBeNull();
    expect(parseStockAmount('1.5', 'quantity', 'tablets').value).toBe(1.5);
    expect(parseStockAmount('2.5', 'quantity', 'mL').value).toBe(2.5);
  });

  test('all three fields blank means "not recorded" (null), not zero', () => {
    expect(validateStockForm({ quantity: '', unit: '  ', threshold: '' })).toEqual({ ok: true, stock: null });
  });

  test('a partly filled form is rejected instead of saving a blank as zero', () => {
    const result = validateStockForm({ quantity: '20', unit: 'tablets', threshold: '' });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors.threshold).toMatch(/Enter the refill threshold/);
  });

  test('a complete form gives trimmed, numeric stock', () => {
    expect(validateStockForm({ quantity: ' 12.5 ', unit: ' mL ', threshold: '5' })).toEqual({
      ok: true,
      stock: { remainingQuantity: 12.5, stockUnit: 'mL', refillThreshold: 5 },
    });
  });

  test.each([
    ['0', -1, '0'],
    ['0.5', -1, '0'],
    ['3', -1, '2'],
    ['3', 1, '4'],
    ['', -1, ''],
    ['', 1, '1'],
    ['abc', -1, 'abc'],
  ])('the − / + buttons: %p %p -> %p (never negative, unknown stays unknown)', (text, change, expected) => {
    expect(stepQuantity(text, change, 'tablets')).toBe(expected);
  });
});
