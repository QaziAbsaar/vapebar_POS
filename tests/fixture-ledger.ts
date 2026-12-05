import { openLedger, type Ledger } from '../src/main/core/connection'

/**
 * A ledger with a tiny `items` table, for the infrastructure tests (backup, restore,
 * encryption, snapshot). Those tests only need *some* row to survive a round trip, so they
 * keep the old bill-manager shape instead of depending on the POS schema.
 */
export interface FixtureLedger extends Ledger {
  create(row: { item_name: string } & Record<string, unknown>): void
  list(): { item_name: string }[]
}

export function openDatabase(dbPath: string, keyHex?: string): FixtureLedger {
  const ledger = openLedger(dbPath, keyHex)
  ledger.raw.exec('CREATE TABLE IF NOT EXISTS items (id INTEGER PRIMARY KEY, item_name TEXT NOT NULL)')
  return {
    ...ledger,
    create: (row) => void ledger.raw.prepare('INSERT INTO items (item_name) VALUES (?)').run(row.item_name),
    list: () => ledger.raw.prepare('SELECT item_name FROM items ORDER BY id').all() as { item_name: string }[]
  }
}
