/**
 * Row arithmetic, in cents.
 *
 * An item's `price` is the price of a *single* unit, so a line is worth the unit
 * price multiplied by the quantity. Every total in the app — the header, the
 * spreadsheet, the report — goes through these two functions, so the UI and the
 * exported files can never disagree about what a row is worth.
 *
 * The multiplication stays in cents, which keeps the result an exact integer.
 * Converting to decimal happens once, at the point of display or export.
 */

/** A row's value in cents: unit price times quantity. */
export function lineTotalCents(priceCents: number, quantity: number): number {
  return priceCents * quantity
}

/** The grand total of every row, in cents. */
export function grandTotalCents(
  rows: readonly { price: number; quantity: number }[]
): number {
  return rows.reduce((sum, row) => sum + lineTotalCents(row.price, row.quantity), 0)
}

/** How many individual units the rows represent. */
export function totalUnits(rows: readonly { quantity: number }[]): number {
  return rows.reduce((sum, row) => sum + row.quantity, 0)
}

/**
 * What a return refunds. The sale's discount is shared out in proportion to the value
 * returned, and the return that empties the sale takes exactly what is left, so a fully
 * returned sale refunds to the cent what was paid.
 */
export function refundCents(
  returnedValue: number,
  sale: { subtotal: number; total: number; refunded: number },
  returnsEverythingLeft: boolean
): number {
  const remaining = sale.total - sale.refunded
  if (returnsEverythingLeft) return remaining
  if (sale.subtotal === 0) return 0
  return Math.min(remaining, Math.round((returnedValue * sale.total) / sale.subtotal))
}
