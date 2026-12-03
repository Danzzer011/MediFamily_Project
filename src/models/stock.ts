import type { Medication, MedicationStock } from './Medication';
import { MAX_STOCK_UNIT_LENGTH } from './validation';

/**
 * Medicine stock rules (FR06), kept free of React and storage so they can be unit-tested
 * and reused by the form, the lists and the repository.
 *
 * Stock is either fully recorded (quantity, unit and threshold) or not recorded at all
 * (all three null), as agreed in the data-storage plan. Unknown stock is never zero.
 */

/** The largest amount accepted, to catch typing mistakes such as 30000000. */
export const MAX_STOCK_AMOUNT = 100000;

/** Units counted in whole items: half a capsule or half a dose is not a valid amount. */
const WHOLE_NUMBER_UNITS = ['capsules', 'doses'];

// digits, optionally a decimal point or comma and at most two decimals: "30", "12.5", "0,25"
const AMOUNT_PATTERN = /^\d{1,6}([.,]\d{1,2})?$/;

export type AmountResult = { value: number; error: null } | { value: null; error: string };

/**
 * Reads one stock amount typed by the user. Blank text is not turned into 0: the caller
 * decides whether blank means "not recorded". Rejects negative, non-finite and malformed
 * values such as "-1", "1e3", "Infinity", "0x10" and "12.345".
 */
export function parseStockAmount(text: string, what: string, unit: string): AmountResult {
  const trimmed = text.trim();
  if (!trimmed) return { value: null, error: `Enter the ${what}.` };
  if (!AMOUNT_PATTERN.test(trimmed)) {
    return { value: null, error: `Enter the ${what} as a number of 0 or more with at most 2 decimals, e.g. 30 or 12.5.` };
  }
  const value = Number(trimmed.replace(',', '.'));
  if (!Number.isFinite(value) || value < 0) return { value: null, error: `Enter the ${what} as a number of 0 or more.` };
  if (value > MAX_STOCK_AMOUNT) return { value: null, error: `Enter at most ${MAX_STOCK_AMOUNT}.` };
  if (WHOLE_NUMBER_UNITS.includes(unit.trim().toLowerCase()) && !Number.isInteger(value)) {
    return { value: null, error: `Use a whole number for ${unit.trim()}.` };
  }
  return { value, error: null };
}

export type StockFormValues = { quantity: string; unit: string; threshold: string };

export type StockFormErrors = { quantity: string; unit: string; threshold: string };

export type StockFormResult =
  | { ok: true; stock: MedicationStock | null }
  | { ok: false; errors: StockFormErrors };

const NO_ERRORS: StockFormErrors = { quantity: '', unit: '', threshold: '' };

/**
 * Checks the Update stock form.
 * - All three fields blank: stock is "not recorded" (null), never 0.
 * - Any field filled: all three are required, so a quantity is never saved without its unit.
 */
export function validateStockForm(values: StockFormValues): StockFormResult {
  const quantity = values.quantity.trim();
  const unit = values.unit.trim();
  const threshold = values.threshold.trim();
  if (!quantity && !threshold && !unit) return { ok: true, stock: null };

  const errors: StockFormErrors = { ...NO_ERRORS };
  if (!unit) errors.unit = 'Enter the unit, e.g. tablets or mL.';
  else if (unit.length > MAX_STOCK_UNIT_LENGTH) errors.unit = `Use at most ${MAX_STOCK_UNIT_LENGTH} characters.`;

  const parsedQuantity = parseStockAmount(quantity, 'remaining quantity', unit);
  const parsedThreshold = parseStockAmount(threshold, 'refill threshold', unit);
  if (parsedQuantity.error) errors.quantity = parsedQuantity.error;
  if (parsedThreshold.error) errors.threshold = parsedThreshold.error;

  if (errors.quantity || errors.unit || errors.threshold || parsedQuantity.value === null || parsedThreshold.value === null) {
    return { ok: false, errors };
  }
  return { ok: true, stock: { remainingQuantity: parsedQuantity.value, stockUnit: unit, refillThreshold: parsedThreshold.value } };
}

/** Server-side style check of a stock value before it is stored (used by the repository). */
export function stockProblem(stock: MedicationStock): string | null {
  const unit = stock.stockUnit.trim();
  if (!unit) return 'Enter the unit, e.g. tablets or mL.';
  if (unit.length > MAX_STOCK_UNIT_LENGTH) return `Use at most ${MAX_STOCK_UNIT_LENGTH} characters.`;
  for (const amount of [stock.remainingQuantity, stock.refillThreshold]) {
    if (typeof amount !== 'number' || !Number.isFinite(amount) || amount < 0 || amount > MAX_STOCK_AMOUNT) {
      return `The quantity and refill threshold must be numbers from 0 to ${MAX_STOCK_AMOUNT}.`;
    }
    if (WHOLE_NUMBER_UNITS.includes(unit.toLowerCase()) && !Number.isInteger(amount)) {
      return `Use whole numbers for ${unit}.`;
    }
  }
  return null;
}

export type RefillStatus = 'refill_needed' | 'in_stock' | 'not_recorded';

type StockFields = Pick<Medication, 'remainingQuantity' | 'stockUnit' | 'refillThreshold'>;

/**
 * FR06: derived from the saved values every time, never stored as a flag.
 * The alert shows when the known quantity is at or below the known threshold and clears
 * as soon as the quantity rises above it. Unknown or invalid values never show an alert.
 */
export function refillStatus(medication: StockFields): RefillStatus {
  const { remainingQuantity: quantity, refillThreshold: threshold, stockUnit } = medication;
  if (
    quantity === null ||
    threshold === null ||
    stockUnit === null ||
    !Number.isFinite(quantity) ||
    !Number.isFinite(threshold)
  ) {
    return 'not_recorded';
  }
  return quantity <= threshold ? 'refill_needed' : 'in_stock';
}

// "12.50" -> "12.5", 3 -> "3": how an amount is written in the form and the lists.
export function formatAmount(amount: number): string {
  return String(Number(amount.toFixed(2)));
}

/** One line describing the saved stock; unknown stock reads "Not recorded", never 0. */
export function stockSummary(medication: StockFields): string {
  if (refillStatus(medication) === 'not_recorded') return 'Not recorded';
  return `${formatAmount(medication.remainingQuantity as number)} ${medication.stockUnit} left`;
}

/**
 * The − / + buttons on the Update stock form. Returns the new text for the quantity field.
 * - Never goes below 0 (−1 at 0.5 gives 0).
 * - A blank or invalid quantity is left unchanged by −, so unknown stock is not turned into 0.
 *   + on a blank field starts counting from 0, because the user explicitly asked for 1.
 */
export function stepQuantity(text: string, change: number, unit: string): string {
  const parsed = parseStockAmount(text, 'quantity', unit);
  if (parsed.value === null) return change > 0 && !text.trim() ? formatAmount(change) : text;
  return formatAmount(Math.max(0, parsed.value + change));
}
