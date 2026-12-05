import { existsSync, mkdtempSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { openDatabase } from './fixture-ledger'

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), 'bm-snapshot-'))
}

const keyHex = () => randomBytes(32).toString('hex')

describe('ItemRepository.snapshotTo', () => {
  it('writes a database file that opens and holds the same rows', () => {
    const dir = tempDir()
    const key = keyHex()
    const repo = openDatabase(join(dir, 'items.db'), key)
    repo.create({
      item_name: 'Ballast',
      price: 4500,
      quantity: 3,
      date_added: '2026-09-21',
      bill_image_path: null
    })

    const snapshot = join(dir, 'snapshot.db')
    repo.snapshotTo(snapshot)

    expect(existsSync(snapshot)).toBe(true)

    const copy = openDatabase(snapshot, key)
    expect(copy.list()).toHaveLength(1)
    expect(copy.list()[0]!.item_name).toBe('Ballast')

    copy.close()
    repo.close()
  })

  it('captures rows written but not yet checkpointed', () => {
    // The point of using the driver rather than copying the file: a row added a
    // moment ago still lives in the -wal file on disk.
    const dir = tempDir()
    const key = keyHex()
    const repo = openDatabase(join(dir, 'items.db'), key)
    repo.create({
      item_name: 'Cable',
      price: 1200,
      quantity: 10,
      date_added: '2026-09-21',
      bill_image_path: null
    })

    // Pin the precondition, or this test only proves what it claims by accident: if
    // a future openDatabase checkpoints after migrating (a plausible "make the backup
    // smaller" change), the row would land in items.db, the assertions below would
    // still pass, and a snapshotTo refactored into a plain file copy would sail
    // through. Asserting the row is still in the -wal is what makes the rest mean
    // "the driver captured un-checkpointed data" rather than "something was copied".
    expect(statSync(`${join(dir, 'items.db')}-wal`).size).toBeGreaterThan(0)

    const snapshot = join(dir, 'snapshot.db')
    repo.snapshotTo(snapshot)

    const copy = openDatabase(snapshot, key)
    expect(copy.list().map((item) => item.item_name)).toEqual(['Cable'])

    copy.close()
    repo.close()
  })
})
