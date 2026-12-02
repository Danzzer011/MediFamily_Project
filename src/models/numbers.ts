const PLAIN_NUMBER = /^\d{1,6}([.,]\d+)?$/;

// "72", "72.5" or "72,5" -> the number. Anything else gives null: 0x10, 1e3, -5, Infinity, 0 and empty text.
export function parsePositiveNumber(text: string): number | null {
  const trimmed = text.trim();
  if (!PLAIN_NUMBER.test(trimmed)) return null;
  const number = Number(trimmed.replace(',', '.'));
  return number > 0 ? number : null;
}

/** The largest value a PostgreSQL `integer` column can hold (blood pressure columns, contract §1.9). */
export const POSTGRES_INTEGER_MAX = 2147483647;

const PLAIN_WHOLE_NUMBER = /^\d+$/;

// True for a whole number from 1 up to the PostgreSQL integer limit, such as 130.
// False for 120.5, 0, -1, NaN, Infinity and anything above the limit.
export function isPositiveWholeNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 && value <= POSTGRES_INTEGER_MAX;
}

// "130" -> 130. Blood pressure is saved as whole numbers (database contract R6), so anything
// with a decimal point or comma gives null, as do 0x10, 1e3, -5, +5, Infinity, 0, empty text
// and numbers too large for the database. Uses the same rule as isPositiveWholeNumber.
export function parsePositiveWholeNumber(text: string): number | null {
  const trimmed = text.trim();
  if (!PLAIN_WHOLE_NUMBER.test(trimmed)) return null;
  const number = Number(trimmed);
  return isPositiveWholeNumber(number) ? number : null;
}

// True for a finite number above zero, such as 6.1 or 82.4. False for 0, -1, NaN and Infinity.
export function isPositiveFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}
