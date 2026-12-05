import type { BackupStatus } from './types'

/**
 * Warn on screen once the newest backup is older than this.
 *
 * Here rather than beside `RUN_AFTER_HOURS` in `src/main/backup.ts` because the renderer applies it too
 * and `tsconfig.web.json` does not include `src/main`. Deliberately later than the run threshold: the app
 * backs up before the point at which it would warn, so a warning means backups have been failing, not
 * merely that a day has passed.
 */
export const STALE_AFTER_HOURS = 24

const HOUR_MS = 60 * 60 * 1000

export function ageInHours(lastBackupAt: string, now: Date): number {
  return (now.getTime() - new Date(lastBackupAt).getTime()) / HOUR_MS
}

/** True when the newest backup is old enough to warn about on screen. */
export function isBackupStale(status: Pick<BackupStatus, 'lastBackupAt'>, now: Date): boolean {
  if (!status.lastBackupAt) return true
  return ageInHours(status.lastBackupAt, now) >= STALE_AFTER_HOURS
}

/**
 * Where the card stops saying "hours ago" and starts saying "days ago".
 *
 * A presentation choice, and kept apart from `STALE_AFTER_HOURS` deliberately: past a day, hours stop
 * reading naturally, which has nothing to do with when the warning should fire. Folding the two together
 * would mean a change to the warning threshold silently rewriting the card's wording.
 */
const HOURS_BEFORE_DAYS = 24

/**
 * Hours in a day — the divisor the day count is taken in.
 *
 * Not `HOURS_BEFORE_DAYS`, and not `STALE_AFTER_HOURS`: three different quantities that happen to share
 * the value 24. This one is a fact about days; the other two are choices about wording and warning.
 */
const HOURS_PER_DAY = 24

/** `1 hour` / `3 hours` — the card's one user-visible sentence has to agree with itself. */
function plural(count: number, unit: string): string {
  return `${count} ${unit}${count === 1 ? '' : 's'}`
}

/**
 * The card's sentence about how old the newest backup is.
 *
 * Takes `now` rather than reading the clock itself, for the same reason `isBackupStale` does: a test can
 * only assert an exact string if it hands in the instant. It also lets the card read the clock once and
 * give both functions the same answer, so the sentence and the warning cannot land on opposite sides of a
 * threshold inside one render.
 */
export function describeLastBackup(status: Pick<BackupStatus, 'lastBackupAt'>, now: Date): string {
  if (!status.lastBackupAt) return 'No backup has been taken yet.'
  const hours = ageInHours(status.lastBackupAt, now)
  if (hours < 1) return 'Last backup: less than an hour ago.'
  if (hours < HOURS_BEFORE_DAYS) return `Last backup: ${plural(Math.floor(hours), 'hour')} ago.`
  return `Last backup: ${plural(Math.floor(hours / HOURS_PER_DAY), 'day')} ago.`
}
