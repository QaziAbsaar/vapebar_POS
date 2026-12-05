/**
 * The date range a report covers, and everything derived from it.
 *
 * Shared by the renderer (which validates the pickers and names the saved file in
 * a toast) and by the main process (which filters the rows and writes the file),
 * so the two cannot disagree about what a range means.
 */

import { formatDisplayDate, isValidIsoDate } from './dates'

/** An inclusive range of calendar dates, both ends 'YYYY-MM-DD'. */
export interface DateRange {
  from: string
  to: string
}

/**
 * Validates a caller-supplied range.
 *
 * Throws an `Error` whose message is shown directly to the user.
 */
export function validateDateRange(range: DateRange): DateRange {
  const from = range?.from
  const to = range?.to

  if (!isValidIsoDate(from)) {
    throw new Error('Please pick a start date.')
  }
  if (!isValidIsoDate(to)) {
    throw new Error('Please pick an end date.')
  }
  // Both are 'YYYY-MM-DD', so a string comparison is the same as a date comparison.
  if (from > to) {
    throw new Error('The start date must be on or before the end date.')
  }

  return { from, to }
}

/** The rows whose date falls inside the range, inclusive of both ends. */
export function filterItemsByRange<T extends { date_added: string }>(
  items: readonly T[],
  range: DateRange
): T[] {
  return items.filter((item) => item.date_added >= range.from && item.date_added <= range.to)
}

/** '2026-06-05 to 2026-09-15'. The unambiguous form, for filenames. */
export function rangeLabel(range: DateRange): string {
  return `${range.from} to ${range.to}`
}

/** '5 Jun 2026 to 15 Sep 2026'. The readable form, for a heading. */
export function describeRange(range: DateRange): string {
  return `${formatDisplayDate(range.from)} to ${formatDisplayDate(range.to)}`
}

/**
 * Filename for a report, without a directory: 'report-2026-06-05_to_2026-09-15.xlsx'.
 *
 * The dates are ISO so that a folder of reports sorts chronologically.
 */
export function reportFileName(range: DateRange, extension: 'xlsx' | 'pdf'): string {
  return `report-${range.from}_to_${range.to}.${extension}`
}
