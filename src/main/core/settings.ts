import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

/**
 * Application settings, stored as one small JSON file beside the database.
 *
 * This module deliberately imports nothing from `electron`, so it is testable
 * under plain Node.
 */

export interface AppSettings {
  /** Absolute path to the folder backups are written into, or null until chosen. */
  backupDir: string | null
  /** How many backup files to keep in `backupDir`. Older ones are deleted. */
  backupRetention: number
  /** Printer receipts go to, by system name, or null for the system default. */
  receiptPrinter: string | null
}

export const DEFAULT_SETTINGS: AppSettings = {
  // 30 nights, so a month of mistakes is recoverable and a USB drive does not
  // quietly fill up.
  backupRetention: 30,
  backupDir: null,
  receiptPrinter: null
}

/** Smallest and largest retention we will honour; anything else falls back to the default. */
const MIN_RETENTION = 1
const MAX_RETENTION = 3650

/**
 * Reads settings, falling back to defaults for anything missing or malformed.
 *
 * A settings file that cannot be parsed must never stop the app from opening —
 * the worst case is that the backup folder has to be chosen again.
 */
export function readSettings(settingsPath: string): AppSettings {
  let raw: unknown
  try {
    raw = JSON.parse(readFileSync(settingsPath, 'utf8'))
  } catch {
    return { ...DEFAULT_SETTINGS }
  }

  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ...DEFAULT_SETTINGS }
  }

  const record = raw as Record<string, unknown>
  const backupDir =
    typeof record['backupDir'] === 'string' && record['backupDir'].length > 0
      ? record['backupDir']
      : DEFAULT_SETTINGS.backupDir

  const retention = record['backupRetention']
  const backupRetention =
    typeof retention === 'number' &&
    Number.isInteger(retention) &&
    retention >= MIN_RETENTION &&
    retention <= MAX_RETENTION
      ? retention
      : DEFAULT_SETTINGS.backupRetention

  const printer = record['receiptPrinter']
  const receiptPrinter = typeof printer === 'string' && printer.length > 0 ? printer : null

  return { backupDir, backupRetention, receiptPrinter }
}

export function writeSettings(settingsPath: string, settings: AppSettings): void {
  mkdirSync(dirname(settingsPath), { recursive: true })
  writeFileSync(settingsPath, JSON.stringify(settings, null, 2), 'utf8')
}
