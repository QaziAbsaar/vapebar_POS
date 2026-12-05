import Database from 'better-sqlite3-multiple-ciphers'
import { closeSync, existsSync, mkdirSync, openSync, readSync } from 'node:fs'
import { dirname } from 'node:path'

/**
 * Opens the encrypted SQLite ledger. Knows nothing about products or sales:
 * the POS schema lives in `../pos/schema.ts` and is applied by the caller.
 *
 * Imports nothing from `electron`, so tests run it under plain Node.
 */

export type SqliteDb = InstanceType<typeof Database>

export interface Ledger {
  /** The underlying driver handle. Repositories prepare their statements on it. */
  raw: SqliteDb
  close(): void
  /**
   * Writes a consistent, encrypted copy of the live database to `destination`.
   *
   * `VACUUM INTO` rather than a file copy, because WAL mode keeps recent writes outside
   * the main file, and rather than the driver's `backup()`, which refuses an encrypted
   * source. The copy inherits the source's cipher. The destination must not exist yet,
   * and this must not run inside a transaction.
   */
  snapshotTo(destination: string): void
}

/**
 * The key this machine supplied did not open the ledger.
 * A type, so `refusal.ts` can branch on it rather than on a sentence.
 */
export class LedgerKeyError extends Error {
  constructor(cause: unknown) {
    super('The ledger key did not open the database.', { cause })
    this.name = 'LedgerKeyError'
  }
}

/** Opens (creating if needed) the database at `dbPath`, keyed with `keyHex` when given. */
export function openLedger(dbPath: string, keyHex?: string): Ledger {
  if (dbPath !== ':memory:') {
    mkdirSync(dirname(dbPath), { recursive: true })
  }

  const db = new Database(dbPath)

  // MUST come before any other pragma: the key applies to the connection, and a pragma
  // that touches the file first would run against it unkeyed.
  if (keyHex !== undefined && dbPath !== ':memory:') {
    db.pragma(`key = "x'${keyHex}'"`)

    // PRAGMA key verifies nothing; a wrong key only shows at the first read.
    try {
      db.prepare('SELECT count(*) AS n FROM sqlite_master').get()
    } catch (cause) {
      db.close()
      throw new LedgerKeyError(cause)
    }
  }

  db.pragma('journal_mode = WAL')
  db.pragma('foreign_keys = ON')

  return {
    raw: db,
    close: () => db.close(),
    snapshotTo(destination) {
      // Doubling single quotes is the SQL string escape; a restore path is chosen by a human.
      db.exec(`VACUUM INTO '${destination.replace(/'/g, "''")}'`)
    }
  }
}

const SQLITE_MAGIC = Buffer.from('SQLite format 3\0', 'latin1')

/**
 * True when the file at `dbPath` is a plaintext SQLite database.
 * Reads 16 header bytes rather than opening it, so it is safe on a file this machine has
 * no key for. A missing file is not plaintext.
 */
export function isPlaintextDatabase(dbPath: string): boolean {
  if (!existsSync(dbPath)) return false
  const header = Buffer.alloc(SQLITE_MAGIC.length)
  const fd = openSync(dbPath, 'r')
  try {
    return readSync(fd, header, 0, header.length, 0) === header.length && header.equals(SQLITE_MAGIC)
  } finally {
    closeSync(fd)
  }
}
