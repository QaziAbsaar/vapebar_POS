// tests/backup-restore.test.ts
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { restoreBackup, runBackup } from '../src/main/backup/backup'
import { openDatabase } from './fixture-ledger'
import { writeSettings } from '../src/main/core/settings'

const PASSPHRASE = 'correct horse battery staple'

/** The ledger key a container is expected to carry, as the 64 hex characters the store deals in. */
const DB_KEY = 'ab'.repeat(32)

/**
 * The version byte, straight after the magic in the clear-text header.
 *
 * A container stamped 1 is exactly what the version 1 app wrote: the same header, the same
 * members, and no key member — which is what `makeContainer` with a null key produces.
 */
const VERSION_OFFSET = 'BMBACKUP'.length

function makeBackup(dir: string): string {
  const backupDir = join(dir, 'backups')
  mkdirSync(backupDir, { recursive: true })
  const billsDir = join(dir, 'bills')
  mkdirSync(billsDir, { recursive: true })
  writeFileSync(join(billsDir, 'image-one.jpg'), Buffer.from([0xff, 0xd8, 0xff, 0xe0]))

  const repo = openDatabase(join(dir, 'items.db'))
  repo.create({
    item_name: 'Ballast',
    price: 4500,
    quantity: 3,
    date_added: '2026-09-21',
    bill_image_path: 'image-one.jpg'
  })

  return backupDir
}

/**
 * Runs one backup of the source directory and returns its path.
 *
 * `dbKeyHex` is required rather than optional, matching the context: a container this app writes
 * always carries the ledger key, and the only container without one — a version 1 — has to be
 * built by hand now, because nothing here can produce it.
 */
async function makeContainer(
  source: string,
  backupDir: string,
  dbKeyHex: string
): Promise<string> {
  const sourceRepo = openDatabase(join(source, 'items.db'))
  const settingsPath = join(source, 'settings.json')
  writeSettings(settingsPath, { backupDir, backupRetention: 30, receiptPrinter: null })

  const { path } = await runBackup(
    {
      dbPath: join(source, 'items.db'),
      billsDir: join(source, 'bills'),
      settingsPath,
      repo: sourceRepo,
      firstRun: false,
      getPassphrase: () => PASSPHRASE,
      lastError: null,
      dbKeyHex
    },
    new Date('2026-09-21T14:30:05Z')
  )
  sourceRepo.close()
  return path
}

describe('restoreBackup', () => {
  it('rebuilds the database and the images', async () => {
    const source = mkdtempSync(join(tmpdir(), 'bm-src-'))
    const backupDir = makeBackup(source)
    const path = await makeContainer(source, backupDir, DB_KEY)

    // A brand new machine: no database, no images.
    const spare = mkdtempSync(join(tmpdir(), 'bm-spare-'))
    const spareDb = join(spare, 'items.db')
    const spareBills = join(spare, 'bills')

    const result = await restoreBackup(path, PASSPHRASE, spareDb, spareBills, () => {}, () => {})

    expect(result.images).toBe(1)
    expect(existsSync(spareDb)).toBe(true)
    expect(existsSync(join(spareBills, 'image-one.jpg'))).toBe(true)

    const restored = openDatabase(spareDb)
    expect(restored.list().map((item) => item.item_name)).toEqual(['Ballast'])
    restored.close()
  })

  it('restores a ledger that the key it adopts actually opens', async () => {
    // The whole path with a real key at both ends: a source ledger sealed under a key, a backup
    // written by `runBackup` carrying it, and a restore onto a machine that has never seen either.
    // The assertion that matters is the last one — what the restore leaves on the spare machine
    // opens under the key the container handed over. Every other test here restores an unsealed
    // ledger, so a container that carried no key, or a restore that dropped it, would leave a file
    // nothing on that machine can read and none of them would notice. That is the failure this
    // exists to catch, and it is found months later on the day the host is gone.
    const source = mkdtempSync(join(tmpdir(), 'bm-src-'))
    const backupDir = join(source, 'backups')
    mkdirSync(backupDir, { recursive: true })
    const billsDir = join(source, 'bills')
    mkdirSync(billsDir, { recursive: true })
    writeFileSync(join(billsDir, 'image-one.jpg'), Buffer.from([0xff, 0xd8, 0xff, 0xe0]))

    const key = 'ab'.repeat(32)
    const settingsPath = join(source, 'settings.json')
    writeSettings(settingsPath, { backupDir, backupRetention: 30, receiptPrinter: null })

    const sourceRepo = openDatabase(join(source, 'items.db'), key)
    sourceRepo.create({
      item_name: 'Ballast',
      price: 4500,
      quantity: 3,
      date_added: '2026-09-21',
      bill_image_path: 'image-one.jpg'
    })

    const { path } = await runBackup(
      {
        dbPath: join(source, 'items.db'),
        billsDir,
        settingsPath,
        repo: sourceRepo,
        firstRun: false,
        dbKeyHex: key,
        getPassphrase: () => PASSPHRASE,
        lastError: null
      },
      new Date('2026-09-21T14:30:05Z')
    )
    sourceRepo.close()

    const spare = mkdtempSync(join(tmpdir(), 'bm-spare-'))
    const spareDb = join(spare, 'items.db')
    const adopted: string[] = []

    await restoreBackup(path, PASSPHRASE, spareDb, join(spare, 'bills'), () => {}, (hex) => {
      adopted.push(hex)
    })

    expect(adopted).toEqual([key])

    const restored = openDatabase(spareDb, adopted[0]!)
    expect(restored.list().map((item) => item.item_name)).toEqual(['Ballast'])
    restored.close()
  })

  it('leaves nothing behind when the passphrase is wrong', async () => {
    const source = mkdtempSync(join(tmpdir(), 'bm-src-'))
    const backupDir = makeBackup(source)
    const path = await makeContainer(source, backupDir, DB_KEY)

    const spare = mkdtempSync(join(tmpdir(), 'bm-spare-'))
    const spareDb = join(spare, 'items.db')

    await expect(restoreBackup(path, 'wrong', spareDb, join(spare, 'bills'))).rejects.toThrow(
      'The passphrase is wrong, or the backup file is damaged.'
    )
    expect(existsSync(spareDb)).toBe(false)
  })

  it('refuses a container with no database member', async () => {
    const spare = mkdtempSync(join(tmpdir(), 'bm-spare-'))
    const spareDb = join(spare, 'items.db')

    // A well-formed container that simply is not one of ours.
    const { writeContainer } = await import('../src/main/backup/backup-format')
    const empty = join(spare, 'empty.vbbackup')
    await writeContainer(
      empty,
      (async function* () {
        yield { name: 'manifest.json', data: Buffer.from('{}', 'utf8') }
      })(),
      PASSPHRASE
    )

    await expect(restoreBackup(empty, PASSPHRASE, spareDb, join(spare, 'bills'))).rejects.toThrow(
      'That backup does not contain a database.'
    )
  })

  it('does not run beforeWrite when the passphrase is wrong', async () => {
    const source = mkdtempSync(join(tmpdir(), 'bm-src-'))
    const backupDir = makeBackup(source)
    const path = await makeContainer(source, backupDir, DB_KEY)

    let closed = false
    await expect(
      restoreBackup(path, 'wrong', join(source, 'out.db'), join(source, 'out-bills'), () => {
        closed = true
      })
    ).rejects.toThrow()

    expect(closed).toBe(false)
  })

  it('leaves the database that is already there untouched when the restore cannot finish', async () => {
    const source = mkdtempSync(join(tmpdir(), 'bm-src-'))
    const backupDir = makeBackup(source)
    const path = await makeContainer(source, backupDir, DB_KEY)

    const spare = mkdtempSync(join(tmpdir(), 'bm-spare-'))
    const spareDb = join(spare, 'items.db')
    const spareBills = join(spare, 'bills')
    writeFileSync(spareDb, 'the ledger that is already here')
    // A directory where an image file belongs, so the failure lands after the database
    // has been staged but before anything has replaced the file in place. Writing
    // straight over spareDb would have destroyed it by this point, and an app whose
    // database is a truncated file cannot start far enough to offer the restore again.
    mkdirSync(spareBills, { recursive: true })
    mkdirSync(join(spareBills, 'image-one.jpg'))

    await expect(restoreBackup(path, PASSPHRASE, spareDb, spareBills)).rejects.toThrow()

    expect(readFileSync(spareDb, 'utf8')).toBe('the ledger that is already here')
    expect(existsSync(`${spareDb}.restoring`)).toBe(false)
  })

  it('restores everything else and reports an image it refused to write', async () => {
    const spare = mkdtempSync(join(tmpdir(), 'bm-spare-'))
    const spareDb = join(spare, 'items.db')
    const spareBills = join(spare, 'bills')

    // A container built by something other than this app: one member's name would write
    // a file outside the bills directory. The container is authenticated, so this cannot
    // arrive by corruption — it was constructed deliberately by something holding the
    // passphrase, which is exactly the case worth reporting rather than swallowing.
    const { writeContainer } = await import('../src/main/backup/backup-format')
    const ledger = 'a database, for the purposes of this test'
    const crafted = join(spare, 'crafted.vbbackup')
    await writeContainer(
      crafted,
      (async function* () {
        yield { name: 'items.db', data: Buffer.from(ledger, 'utf8') }
        yield { name: 'bills/../escaped.jpg', data: Buffer.from('not written') }
        yield { name: 'bills/kept.jpg', data: Buffer.from('written') }
      })(),
      PASSPHRASE
    )

    const result = await restoreBackup(crafted, PASSPHRASE, spareDb, spareBills)

    // Not abandoned over one bad name — on the day this runs, a partial ledger beats
    // none — but handed back, so the caller can tell the clerk which bills are missing.
    expect(result.images).toBe(1)
    expect(result.skipped).toEqual(['../escaped.jpg'])
    expect(readFileSync(join(spareBills, 'kept.jpg'), 'utf8')).toBe('written')
    expect(readFileSync(spareDb, 'utf8')).toBe(ledger)
    expect(existsSync(join(spare, 'escaped.jpg'))).toBe(false)
  })

  it('restores a version 1 container, so the backups the office already holds still work', async () => {
    const source = mkdtempSync(join(tmpdir(), 'bm-src-'))
    makeBackup(source)
    const spare = mkdtempSync(join(tmpdir(), 'bm-spare-'))
    const spareDb = join(spare, 'items.db')

    // Built by hand, because nothing here can write one any more: `dbKeyHex` is required, so every
    // container this app produces carries a key member and none of them is a version 1 container.
    // What the office actually holds was written by the version 1 app, and this is what that is —
    // the same header, the same members, and no key member. Reaching it through `runBackup` would
    // have meant stripping the key and then patching the version byte, which tests the patch rather
    // than the thing the office has on their drive.
    const { writeContainer } = await import('../src/main/backup/backup-format')
    const path = join(spare, 'version-1.vbbackup')

    // VACUUM INTO rather than reading items.db: the source database runs in WAL mode, so the file
    // alone does not hold everything that was committed to it.
    const snapshot = join(spare, 'snapshot.db')
    const sourceRepo = openDatabase(join(source, 'items.db'))
    sourceRepo.snapshotTo(snapshot)
    sourceRepo.close()

    await writeContainer(
      path,
      (async function* () {
        yield { name: 'manifest.json', data: Buffer.from('{}', 'utf8') }
        yield { name: 'items.db', data: readFileSync(snapshot) }
        yield { name: 'bills/image-one.jpg', data: Buffer.from([0xff, 0xd8, 0xff, 0xe0]) }
      })(),
      PASSPHRASE
    )

    // Stamped 1, which is the only thing that separates the container the app has been
    // writing for months from the one it writes now with no key to carry. Refusing it is the
    // failure this whole feature exists to prevent: the office's own cold spare, told its
    // backups come from a different version of the app.
    const raw = readFileSync(path)
    raw.writeUInt8(1, VERSION_OFFSET)
    writeFileSync(path, raw)

    // No key callback, and that is the point: a version 1 container has no key member to
    // adopt, so nothing here may insist on one.
    const result = await restoreBackup(path, PASSPHRASE, spareDb, join(spare, 'bills'))

    expect(result.images).toBe(1)
    const restored = openDatabase(spareDb)
    expect(restored.list().map((item) => item.item_name)).toEqual(['Ballast'])
    restored.close()
  })

  it('re-wraps the key the container carries, for this machine', async () => {
    const source = mkdtempSync(join(tmpdir(), 'bm-src-'))
    const backupDir = makeBackup(source)
    const path = await makeContainer(source, backupDir, DB_KEY)

    const spare = mkdtempSync(join(tmpdir(), 'bm-spare-'))
    const spareDb = join(spare, 'items.db')
    const adopted: string[] = []

    await restoreBackup(path, PASSPHRASE, spareDb, join(spare, 'bills'), () => {}, (hex) => {
      adopted.push(hex)
    })

    // The hex the store deals in, round-tripped through the container's bytes: a member
    // carrying 32 bytes has to come back as the 64 characters `adopt` accepts.
    expect(adopted).toEqual([DB_KEY])
    expect(existsSync(spareDb)).toBe(true)
  })

  it("leaves the live ledger and its own bill alone when the container key cannot be stored", async () => {
    const source = mkdtempSync(join(tmpdir(), 'bm-src-'))
    const backupDir = makeBackup(source)
    const path = await makeContainer(source, backupDir, DB_KEY)

    const spare = mkdtempSync(join(tmpdir(), 'bm-spare-'))
    const spareDb = join(spare, 'items.db')
    const spareBills = join(spare, 'bills')
    mkdirSync(spareBills, { recursive: true })
    // The machine's own ledger and its own bill, neither of them the restored one.
    writeFileSync(spareDb, 'the ledger that is already here')
    writeFileSync(join(spareBills, 'its-own-image.jpg'), 'its own bill')
    let closed = false

    await expect(
      restoreBackup(
        path,
        PASSPHRASE,
        spareDb,
        spareBills,
        () => {
          closed = true
        },
        () => {
          throw new Error('the keystore refused it')
        }
      )
    ).rejects.toThrow('the keystore refused it')

    // Not "nothing changed on the machine", which this test used to be called and never
    // proved: the container's images are written before this point and are not rolled back,
    // so the assertion below is that the extra one is there. It is harmless — a bill image is
    // named after a fresh UUID when it is imported, so the file the live ledger's rows point
    // at was never the one that could be overwritten — but a test claiming more than it
    // checks is how the bills directory went unnoticed the first time.
    expect(readFileSync(spareDb, 'utf8')).toBe('the ledger that is already here')
    expect(readFileSync(join(spareBills, 'its-own-image.jpg'), 'utf8')).toBe('its own bill')
    expect(existsSync(join(spareBills, 'image-one.jpg'))).toBe(true)
    expect(existsSync(`${spareDb}.restoring`)).toBe(false)

    // Closed, and that is the price of the order: a store that refuses the key can only be
    // found out by trying it, and trying it before the close is what used to leave the machine
    // holding the backup's key over a ledger still sealed with its own. What is left behind is
    // a closed connection over intact data, which a restart clears, rather than a key that
    // opens nothing this machine still has.
    expect(closed).toBe(true)
  })

  it('leaves the machine its own key when a later step of the restore fails', async () => {
    const source = mkdtempSync(join(tmpdir(), 'bm-src-'))
    const backupDir = makeBackup(source)
    const path = await makeContainer(source, backupDir, DB_KEY)

    const spare = mkdtempSync(join(tmpdir(), 'bm-spare-'))
    const spareDb = join(spare, 'items.db')
    writeFileSync(spareDb, 'the ledger that is already here')

    // The key this machine already holds, and the key the container carries. Handing over the
    // container's key replaces its own, so a restore that adopts and then fails while the
    // machine's own ledger is still the one on disk destroys the one key that opens it: the
    // ledger sits there untouched, and nothing can read it until someone re-runs the restore.
    // `beforeWrite` is the fallible step that used to run after the adopt; it is what fails here.
    const own = 'cd'.repeat(32)
    let store = own
    const adopted: string[] = []

    await expect(
      restoreBackup(
        path,
        PASSPHRASE,
        spareDb,
        join(spare, 'bills'),
        () => {
          throw new Error('the database would not close')
        },
        (hex) => {
          store = hex
          adopted.push(hex)
        }
      )
    ).rejects.toThrow('the database would not close')

    expect(adopted).toEqual([])
    expect(store).toBe(own)
    expect(readFileSync(spareDb, 'utf8')).toBe('the ledger that is already here')
    expect(existsSync(`${spareDb}.restoring`)).toBe(false)
  })

  it('refuses a container carrying a key when the restore has nowhere to put it', async () => {
    const source = mkdtempSync(join(tmpdir(), 'bm-src-'))
    const backupDir = makeBackup(source)
    const path = await makeContainer(source, backupDir, DB_KEY)

    const spare = mkdtempSync(join(tmpdir(), 'bm-spare-'))
    const spareDb = join(spare, 'items.db')

    await expect(
      restoreBackup(path, PASSPHRASE, spareDb, join(spare, 'bills'))
    ).rejects.toThrow('That backup carries the ledger key, and this restore was not given a keystore')

    // Refused, not restored-without-the-key: the database would be a file nothing on this
    // machine could open, and nothing downstream would say so.
    expect(existsSync(spareDb)).toBe(false)
  })
})
