import { existsSync, mkdtempSync, readFileSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { openDatabase } from './fixture-ledger'

const MAGIC = Buffer.from('SQLite format 3\0', 'latin1')

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), 'bm-enc-'))
}

const keyHex = () => randomBytes(32).toString('hex')

describe('openDatabase with a key', () => {
  it('creates a database that is not readable as plaintext', () => {
    const path = join(tempDir(), 'items.db')
    const repo = openDatabase(path, keyHex())
    repo.create({
      item_name: 'Ballast',
      price: 4500,
      quantity: 3,
      date_added: '2026-09-21',
      bill_image_path: null
    })
    repo.close()

    expect(readFileSync(path).subarray(0, 16).equals(MAGIC)).toBe(false)
  })

  it('reads back with the same key and refuses a different one', () => {
    const path = join(tempDir(), 'items.db')
    const key = keyHex()
    openDatabase(path, key).close()

    const reopened = openDatabase(path, key)
    expect(reopened.list()).toHaveLength(0)
    reopened.close()

    // A wrong key does not fail at PRAGMA key — it fails at the first read, which is
    // why openDatabase reads before it declares the key good. Asserting the message and
    // not a bare throw is what pins that read: delete the read and the failure arrives
    // from the schema exec two statements later, in SQLite's own words, so a bare
    // toThrow() would keep passing for a reason that has nothing to do with the read.
    expect(() => openDatabase(path, keyHex())).toThrow(
      'The ledger key did not open the database.'
    )
  })

  it('refuses to open an encrypted database with no key at all', () => {
    const path = join(tempDir(), 'items.db')
    openDatabase(path, keyHex()).close()
    expect(() => openDatabase(path)).toThrow()
  })

  it('still opens :memory: without a key', () => {
    expect(openDatabase(':memory:').list()).toEqual([])
  })

  it('ignores a key passed with :memory:, which cannot be encrypted', () => {
    // `PRAGMA key` throws outright on an in-memory database ("Setting key not supported
    // for in-memory or temporary databases"), so the key is dropped rather than passed
    // through. A key here is ignored, not refused.
    const repo = openDatabase(':memory:', keyHex())
    expect(repo.list()).toEqual([])
    repo.close()
  })
})

describe('snapshotTo', () => {
  it('writes a snapshot that is encrypted and needs the key', () => {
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

    const snapshot = join(dir, 'snapshot.db')
    repo.snapshotTo(snapshot)
    repo.close()

    // The assertion that distinguishes a real snapshot from a plaintext copy wearing
    // a .db extension. A file copy, or the driver's own backup(), fails one of these.
    expect(readFileSync(snapshot).subarray(0, 16).equals(MAGIC)).toBe(false)
    expect(() => openDatabase(snapshot)).toThrow()

    const copy = openDatabase(snapshot, key)
    expect(copy.list().map((item) => item.item_name)).toEqual(['Cable'])
    copy.close()
  })

  it('captures rows written but not yet checkpointed', () => {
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

    // Pin the precondition, or this only proves what it claims by accident: if a
    // future openDatabase checkpoints after migrating, the row would land in items.db
    // and a snapshotTo refactored into a plain file copy would sail through.
    expect(statSync(join(dir, 'items.db-wal')).size).toBeGreaterThan(0)

    const snapshot = join(dir, 'snapshot.db')
    repo.snapshotTo(snapshot)
    repo.close()

    const copy = openDatabase(snapshot, key)
    expect(copy.list().map((item) => item.item_name)).toEqual(['Cable'])
    copy.close()
  })

  it('leaves no write-ahead log beside the snapshot', () => {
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

    const snapshot = join(dir, 'snapshot.db')
    repo.snapshotTo(snapshot)
    repo.close()

    expect(existsSync(`${snapshot}-wal`)).toBe(false)
    expect(existsSync(`${snapshot}-shm`)).toBe(false)
  })
})
