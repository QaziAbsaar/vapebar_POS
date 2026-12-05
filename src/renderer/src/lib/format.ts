/**
 * Money and date formatting.
 *
 * The database stores prices as an integer number of cents. Conversion to and
 * from a decimal string happens only here, at the form boundary, so a stray
 * float never reaches SQLite.
 */

import { formatCents } from '../../../shared/currency'
import { formatDisplayDate, isoToLocalDate, todayIso } from '../../../shared/dates'
import { lineTotalCents } from '../../../shared/totals'

/**
 * Date and money helpers re-exported from the shared modules so the UI, the
 * spreadsheet, and the report can never format a value differently. `formatCents`,
 * `formatDate`, `isoToDate`, and `todayIso` are the names the components use.
 */
export { formatCents, formatDisplayDate as formatDate, isoToLocalDate as isoToDate, todayIso }

/** Accepts "45", "45.5", "45.50", "Rs 1,299.99". Rejects anything finer than a cent. */
const PRICE_PATTERN = /^\d+(\.\d{1,2})?$/

/**
 * Parses user input into whole cents.
 * Throws an `Error` whose message is shown directly in the form, so it is
 * written for the person typing, not for a log.
 */
export function parsePriceToCents(raw: string): number {
  const cleaned = String(raw ?? '')
    .trim()
    // Tolerate however the user writes the currency, since the field is free text.
    .replace(/pkr/gi, '')
    .replace(/rs\.?/gi, '')
    .replace(/[₨,\s]/g, '')

  if (!cleaned) {
    throw new Error('Please enter a price.')
  }
  if (!PRICE_PATTERN.test(cleaned)) {
    throw new Error('Enter a price like 4500.00 — numbers only, with at most two decimal places.')
  }

  const [whole, fraction = ''] = cleaned.split('.')
  const cents = Number(whole) * 100 + Number(fraction.padEnd(2, '0'))

  if (!Number.isSafeInteger(cents)) {
    throw new Error('That price is too large. Please check it and try again.')
  }
  return cents
}

/** Cents to the plain decimal string an editable input expects: 4500 becomes "45.00". */
export function centsToInputValue(cents: number): string {
  const safe = Number.isFinite(cents) ? Math.round(cents) : 0
  return (safe / 100).toFixed(2)
}

/**
 * A row's value as one line of prose, for the places that describe an item rather
 * than tabulate it.
 *
 * At a quantity of one this is just the price; above one it spells the
 * multiplication out, so a summary never implies a row is worth less than it is.
 */
export function formatQuantityLine(quantity: number, unitCents: number): string {
  const units = Number.isFinite(quantity) ? Math.max(1, Math.round(quantity)) : 1
  if (units === 1) return formatCents(unitCents)
  return `${units} × ${formatCents(unitCents)} = ${formatCents(lineTotalCents(unitCents, units))}`
}

const QUANTITY_PATTERN = /^\d+$/

/**
 * Parses the quantity field. Whole numbers of at least 1, nothing else — a
 * fractional number of drills is not a thing.
 *
 * The database enforces an upper bound as well; this only catches what a person
 * can see is wrong as they type.
 */
export function parseQuantity(raw: string): number {
  const cleaned = String(raw ?? '').trim()

  if (!cleaned) {
    throw new Error('Please enter a quantity.')
  }
  if (!QUANTITY_PATTERN.test(cleaned)) {
    throw new Error('Enter a quantity like 3 — whole numbers only.')
  }

  const value = Number(cleaned)
  if (value < 1) {
    throw new Error('Quantity must be at least 1.')
  }
  return value
}

/** Whole units for an editable input: 3 becomes "3". */
export function quantityToInputValue(quantity: number): string {
  return String(Number.isFinite(quantity) ? Math.max(1, Math.round(quantity)) : 1)
}

/** A local-midnight Date back to 'YYYY-MM-DD'. */
export function dateToIso(date: Date): string {
  return todayIso(date)
}
