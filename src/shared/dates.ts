/**
 * Calendar helpers shared by the UI, the spreadsheet, and the report.
 *
 * Everything here works on the plain 'YYYY-MM-DD' strings the database stores.
 * Dates are parsed by hand rather than through `new Date(iso)`, which reads a
 * bare date as UTC midnight and can land on the previous day west of Greenwich.
 */

const MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec'
]

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/

/**
 * True when `value` is a real calendar date.
 *
 * Rejects both malformed strings and dates that do not exist, such as
 * 2026-02-30, which `Date` would silently roll forward into March.
 */
export function isValidIsoDate(value: unknown): value is string {
  if (typeof value !== 'string') return false
  const match = ISO_DATE.exec(value)
  if (!match) return false

  const [, year, month, day] = match.map(Number)
  const probe = new Date(Date.UTC(year, month - 1, day))
  return (
    probe.getUTCFullYear() === year &&
    probe.getUTCMonth() === month - 1 &&
    probe.getUTCDate() === day
  )
}

/** 'YYYY-MM-DD' to '16 Sep 2026'. An unparseable value is returned unchanged. */
export function formatDisplayDate(iso: string): string {
  const match = ISO_DATE.exec(iso)
  if (!match) return iso
  const [, year, month, day] = match
  const name = MONTHS[Number(month) - 1]
  return name ? `${day} ${name} ${year}` : iso
}

function pad(value: number): string {
  return String(value).padStart(2, '0')
}

/** Today in the local calendar as 'YYYY-MM-DD'. */
export function todayIso(now: Date = new Date()): string {
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
}

/** 'YYYY-MM-DD' to a local-midnight Date, for handing to a calendar widget. */
export function isoToLocalDate(iso: string): Date | undefined {
  const match = ISO_DATE.exec(iso)
  if (!match) return undefined
  const [, year, month, day] = match
  return new Date(Number(year), Number(month) - 1, Number(day))
}

/**
 * A date and time as one readable line: '16 Sep 2026 at 4:43 pm'.
 *
 * Written out rather than left to `toLocaleString`, whose output follows the
 * machine's region settings. A bare '9/16/2026' is read as 9 September by half
 * the world, which is not a thing to leave to chance in a report.
 */
export function formatStamp(now: Date = new Date()): string {
  const hours24 = now.getHours()
  const suffix = hours24 < 12 ? 'am' : 'pm'
  const hours = hours24 % 12 === 0 ? 12 : hours24 % 12

  return `${formatDisplayDate(todayIso(now))} at ${hours}:${pad(now.getMinutes())} ${suffix}`
}
