/**
 * Currency configuration, shared by the UI and the spreadsheet export so the two
 * can never drift apart.
 *
 * The app is used in Pakistan, so amounts are shown and exported in Pakistani
 * Rupees. Change the symbol here to change it everywhere.
 */

/** Prefix used for every displayed and exported amount. */
export const CURRENCY_SYMBOL = 'Rs'

/** Locale used for digit grouping. en-PK groups in threes, as PKR is normally written. */
export const CURRENCY_LOCALE = 'en-PK'

/**
 * Excel number format for a currency cell.
 *
 * The symbol is a quoted literal rather than a locale-dependent currency token,
 * so the figure reads the same whichever regional settings the reader's Excel has.
 */
export const CURRENCY_NUMBER_FORMAT = `"${CURRENCY_SYMBOL} "#,##0.00`

/**
 * Renders whole cents as a display string: 4500 becomes "Rs 45.00".
 *
 * Written by hand rather than with `Intl.NumberFormat`'s currency style, which
 * would place the symbol according to the locale and print the minor unit
 * differently per region. The grouping above is all the locale is used for.
 */
export function formatCents(cents: number): string {
  const safe = Number.isFinite(cents) ? Math.round(cents) : 0
  const negative = safe < 0
  const absolute = Math.abs(safe)
  const whole = Math.floor(absolute / 100)
  const fraction = String(absolute % 100).padStart(2, '0')

  return `${negative ? '-' : ''}${CURRENCY_SYMBOL} ${whole.toLocaleString(CURRENCY_LOCALE)}.${fraction}`
}
