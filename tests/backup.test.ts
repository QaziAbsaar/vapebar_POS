import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { backupFileName, readStatus, runBackup, shouldRunBackup } from '../src/main/backup/backup'
import { describeLastBackup, isBackupStale } from '../src/shared/backup-staleness'
import { openDatabase, type FixtureLedger as ItemRepository } from './fixture-ledger'
import { readContainer } from '../src/main/backup/backup-format'
import { writeSettings } from '../src/main/core/settings'

const PASSPHRASE = 'correct horse battery staple'

/** The ledger key a backup is expected to carry, as the 64 hex characters the store deals in. */
const DB_KEY = 'ab'.repeat(32)

interface Fixture {
  ctx: Parameters<typeof runBackup>[0]
  repo: ItemRepository
  backupDir: string
  dir: string
}

function fixture(): Fixture {
  const dir = mkdtempSync(join(tmpdir(), 'bm-backup-'))
  const backupDir = join(dir, 'backups')
  mkdirSync(backupDir, { recursive: true })
  const billsDir = join(dir, 'bills')
  mkdirSync(billsDir, { recursive: true })

  const settingsPath = join(dir, 'settings.json')
  writeSettings(settingsPath, { backupDir, backupRetention: 3, receiptPrinter: null })

  const dbPath = join(dir, 'items.db')
  const repo = openDatabase(dbPath)
  repo.create({
    item_name: 'Ballast',
    price: 4500,
    quantity: 3,
    date_added: '2026-09-21',
    bill_image_path: 'image-one.jpg'
  })

  writeFileSync(join(billsDir, 'image-one.jpg'), Buffer.from([0xff, 0xd8, 0xff, 0xe0]))

  return {
    dir,
    backupDir,
    repo,
    ctx: {
      dbPath,
      billsDir,
      settingsPath,
      repo,
      firstRun: false,
      dbKeyHex: DB_KEY,
      getPassphrase: () => PASSPHRASE,
      lastError: null
    }
  }
}

describe('backupFileName', () => {
  it('sorts chronologically as text and is safe on Windows', () => {
    const name = backupFileName(new Date('2026-09-21T14:30:05Z'))
    expect(name).not.toContain(':')
    expect(name.endsWith('.vbbackup')).toBe(true)
    expect(backupFileName(new Date('2026-09-21T14:30:05Z')) < backupFileName(new Date('2026-09-22T09:00:00Z'))).toBe(true)
  })
})

describe('runBackup', () => {
  it('writes a container holding the database, the manifest and every image', async () => {
    const f = fixture()
    const { path } = await runBackup(f.ctx, new Date('2026-09-21T14:30:05Z'))

    const members = await readContainer(path, PASSPHRASE)
    const names = members.map((member) => member.name)

    expect(names).toContain('manifest.json')
    expect(names).toContain('items.db')
    expect(names).toContain('bills/image-one.jpg')
    f.repo.close()
  })

  it('carries the database key, so a cold spare can open what it restores', async () => {
    const f = fixture()
    const { path } = await runBackup(f.ctx, new Date('2026-09-21T14:30:05Z'))

    const members = await readContainer(path, PASSPHRASE)
    const key = members.find((member) => member.name === 'db-key.bin')

    // The member name is written out rather than imported: it is the name a container from
    // this app has on the wire, and every backup the office will ever restore depends on it.
    // The bytes are asserted too, so a member that exists but holds the wrong key — the state
    // that restores a ledger nothing on the spare machine can open — is not mistaken for this.
    expect(key?.data.toString('hex')).toBe(DB_KEY)
    f.repo.close()
  })

  it('never writes a version 2 container that carries no key', async () => {
    const f = fixture()
    const { path } = await runBackup(f.ctx, new Date('2026-09-21T14:30:05Z'))

    const members = await readContainer(path, PASSPHRASE)

    // This is what the required `dbKeyHex` is for, and the assertion is about the outcome rather
    // than the field. The version byte is written unconditionally and the key member was not, so a
    // container could be stamped 2 — the version a restoring machine reads as "this carries the key
    // a cold spare needs" — and carry none. `restoreBackup` deliberately tolerates a missing key
    // member, because that is what a version 1 container is, so it would report success over a
    // ledger nothing on that machine could open, found months later. Making the field required
    // stops that container being reachable through this function at all; these two lines pin that
    // the two really do travel together.
    // The version byte, straight after the magic in the clear-text header.
    expect(readFileSync(path).readUInt8('BMBACKUP'.length)).toBe(2)

    // Not an empty member either: nothing reads a zero-length key, and `adopt` refuses one. The
    // database is asserted as well, so "carries a key" cannot be satisfied by a container that is
    // empty for some other reason.
    expect(members.map((member) => member.name)).toContain('db-key.bin')
    expect(members.map((member) => member.name)).toContain('items.db')
    f.repo.close()
  })

  it('refuses to write a container when the key it was handed is not a key', async () => {
    const f = fixture()
    // `Buffer.from` reads hex until the first character it cannot, so junk becomes a short
    // member — or, for this one, an empty one. The read-back compares member names, so a
    // zero-length key member is a backup that reports success while carrying a key that
    // `adopt` will refuse: discovered on a cold spare, on the day the host is gone. The
    // second value is what a bare length check would let through, and the third is the reverse:
    // valid hex that round-trips perfectly and is simply too short to be a key, which a
    // round-trip check alone lets through.
    for (const junk of ['not-a-key', 'zz'.repeat(32), 'ab']) {
      await expect(
        runBackup({ ...f.ctx, dbKeyHex: junk }, new Date('2026-09-21T14:30:05Z'))
      ).rejects.toThrow('The ledger key is not a key, so the backup was not written.')
    }

    // Refused before the container is opened, so the folder holds no half-written file and
    // no `.part` left behind by a run that thought it had succeeded.
    expect(readdirSync(f.backupDir)).toEqual([])
    f.repo.close()
  })

  it('fails loudly when no backup folder has been chosen', async () => {
    const f = fixture()
    writeSettings(f.ctx.settingsPath, { backupDir: null, backupRetention: 3, receiptPrinter: null })

    await expect(runBackup(f.ctx)).rejects.toThrow('No backup folder has been chosen yet.')
    f.repo.close()
  })

  it('clears an abandoned snapshot even when it cannot go on to make a backup', async () => {
    const f = fixture()
    const scratchDir = mkdtempSync(join(tmpdir(), 'bm-scratch-'))
    const saved = { TMPDIR: process.env.TMPDIR, TEMP: process.env.TEMP }
    process.env.TMPDIR = scratchDir
    process.env.TEMP = scratchDir

    try {
      // Tidying up must not be conditional on the tidying-up launch being in good order.
      // The launch that cannot back up at all — no folder chosen, no passphrase, a
      // settings file it cannot read — is the one most likely to be following a power
      // cut, and the abandoned plaintext snapshot is still sitting there.
      const abandoned = join(scratchDir, 'bm-snapshot-33333333-3333-3333-3333-333333333333.db')
      writeFileSync(abandoned, 'a plaintext copy of the ledger')
      const old = new Date(Date.now() - 2 * 60 * 60 * 1000)
      utimesSync(abandoned, old, old)

      writeSettings(f.ctx.settingsPath, { backupDir: null, backupRetention: 3, receiptPrinter: null })

      await expect(runBackup(f.ctx, new Date('2026-09-21T14:30:05Z'))).rejects.toThrow(
        'No backup folder has been chosen yet.'
      )

      expect(existsSync(abandoned)).toBe(false)
    } finally {
      for (const [name, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[name]
        else process.env[name] = value
      }
      f.repo.close()
    }
  })

  it('fails loudly when no passphrase has been set', async () => {
    const f = fixture()
    const ctx = { ...f.ctx, getPassphrase: () => null }

    await expect(runBackup(ctx)).rejects.toThrow('No backup passphrase has been set yet.')
    f.repo.close()
  })

  // Four containers, not one: retention can only be shown by making more backups than are
  // kept, and each of them is a real encrypted container. That makes this the heaviest test
  // in the suite — about twice the cost of the two-container tests around it — and it is why
  // the global ceiling in vitest.config.ts is set where it is. Under load it has come within
  // a couple of hundred milliseconds of the 5s default, and a timeout here abandons this
  // test's async work into the next one, which then fails instead.
  it('keeps only the retention count, newest first', async () => {
    const f = fixture()
    for (const day of ['20', '21', '22', '23']) {
      await runBackup(f.ctx, new Date(`2026-09-${day}T14:30:05Z`))
    }

    const kept = readdirSync(f.backupDir).filter((name) => name.endsWith('.vbbackup')).sort()
    expect(kept).toHaveLength(3)
    expect(kept[0]).toContain('2026-09-21')
    expect(kept[2]).toContain('2026-09-23')
    f.repo.close()
  })

  it('fails rather than quietly dropping the bills when the bills folder cannot be read', async () => {
    const f = fixture()
    // A file where the bills directory should be: readdir fails with ENOTDIR on every
    // platform, so this needs no chmod and behaves the same on Windows. Treating that
    // as "no images yet" would produce a backup that reports success while holding none
    // of the bills — and nothing would surface until the day it was restored.
    rmSync(f.ctx.billsDir, { recursive: true })
    writeFileSync(f.ctx.billsDir, 'not a directory')

    await expect(runBackup(f.ctx, new Date('2026-09-21T14:30:05Z'))).rejects.toThrow()
    f.repo.close()
  })

  it('leaves no file behind when a write fails partway through', async () => {
    const f = fixture()
    // A directory where an image file should be. The listing above still returns it,
    // and the read that follows fails — so the container has already been opened and
    // half written when the failure lands. That is the shape that used to leave a
    // truncated backup sitting at the real filename, which the next launch read as a
    // fresh successful backup and which suppressed the retry for another 20 hours.
    rmSync(join(f.ctx.billsDir, 'image-one.jpg'))
    mkdirSync(join(f.ctx.billsDir, 'image-one.jpg'))

    await expect(runBackup(f.ctx, new Date('2026-09-21T14:30:05Z'))).rejects.toThrow()

    expect(readdirSync(f.backupDir)).toEqual([])

    const status = await readStatus(f.ctx)
    expect(status.lastBackupAt).toBeNull()
    expect(status.backupCount).toBe(0)
    f.repo.close()
  })

  it('does not leave the plaintext database snapshot behind when the write fails', async () => {
    const f = fixture()
    // Point the OS temp directory at a folder of our own, so the assertion below is
    // about this run and nothing else. Both names, because POSIX reads TMPDIR and
    // Windows reads TEMP.
    const scratchDir = mkdtempSync(join(tmpdir(), 'bm-scratch-'))
    const saved = { TMPDIR: process.env.TMPDIR, TEMP: process.env.TEMP }
    process.env.TMPDIR = scratchDir
    process.env.TEMP = scratchDir

    try {
      // A backup directory that is really a file: the snapshot is taken, and then the
      // very first write fails. This is the unplugged-drive path, and it is the one
      // where the old shape leaked one full plaintext database copy per attempt.
      rmSync(f.backupDir, { recursive: true })
      writeFileSync(f.backupDir, 'not a directory')

      await expect(runBackup(f.ctx, new Date('2026-09-21T14:30:05Z'))).rejects.toThrow()

      // The snapshot is an unencrypted copy of the whole database. Leaving it in the
      // temp directory puts a readable database on disk outside the app entirely.
      expect(readdirSync(scratchDir)).toEqual([])
    } finally {
      for (const [name, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[name]
        else process.env[name] = value
      }
      f.repo.close()
    }
  })

  it('does not leave a partial snapshot behind when the snapshot itself fails', async () => {
    const f = fixture()
    const scratchDir = mkdtempSync(join(tmpdir(), 'bm-scratch-'))
    const saved = { TMPDIR: process.env.TMPDIR, TEMP: process.env.TEMP }
    process.env.TMPDIR = scratchDir
    process.env.TEMP = scratchDir

    try {
      // A snapshot that fails after creating its destination. The driver opens the file
      // before copying pages into it, so the partial copy is already on disk when the
      // failure lands — and it is a plaintext database either way. `performBackup`'s finally
      // is the only thing that can reach it: `planMembers` never returns, so it never
      // gets the chance to hand the path back.
      const failing = {
        ...f.ctx,
        repo: {
          snapshotTo: (destination: string) => {
            writeFileSync(destination, 'half a plaintext database')
            throw new Error('the snapshot failed')
          }
        } as unknown as ItemRepository
      }

      await expect(runBackup(failing, new Date('2026-09-21T14:30:05Z'))).rejects.toThrow(
        'the snapshot failed'
      )

      expect(readdirSync(scratchDir)).toEqual([])
    } finally {
      for (const [name, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[name]
        else process.env[name] = value
      }
      f.repo.close()
    }
  })

  it('clears a plaintext snapshot an earlier run had no chance to delete', async () => {
    const f = fixture()
    const scratchDir = mkdtempSync(join(tmpdir(), 'bm-scratch-'))
    const saved = { TMPDIR: process.env.TMPDIR, TEMP: process.env.TEMP }
    process.env.TMPDIR = scratchDir
    process.env.TEMP = scratchDir

    try {
      // A process killed during a snapshot — a power cut mid-backup — runs no `finally`,
      // so its plaintext copy of the database stays in the temp directory. On Windows
      // nothing ever clears it. The next launch is what has to, and the next launch is
      // the first thing that happens after a power cut.
      const abandoned = join(scratchDir, 'bm-snapshot-11111111-1111-1111-1111-111111111111.db')
      writeFileSync(abandoned, 'a plaintext copy of the ledger')
      const old = new Date(Date.now() - 2 * 60 * 60 * 1000)
      utimesSync(abandoned, old, old)

      // Neither of these is ours to delete: a file from another program that happens to
      // share the directory, and a snapshot young enough to belong to a run happening
      // right now. Removing the second would pull the file out from under a live backup.
      const foreign = join(scratchDir, 'some-other-program.db')
      writeFileSync(foreign, 'not ours')
      const live = join(scratchDir, 'bm-snapshot-22222222-2222-2222-2222-222222222222.db')
      writeFileSync(live, 'a run that is happening right now')

      await runBackup(f.ctx, new Date('2026-09-21T14:30:05Z'))

      expect(existsSync(abandoned)).toBe(false)
      expect(existsSync(foreign)).toBe(true)
      expect(existsSync(live)).toBe(true)
    } finally {
      for (const [name, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[name]
        else process.env[name] = value
      }
      f.repo.close()
    }
  })

  it('turns a second backup started in the same second into the first one', async () => {
    const f = fixture()
    const now = new Date('2026-09-21T14:30:05Z')

    // Two clicks in the same second, or a click landing on the hourly tick. Both runs
    // would share the `.part` path and the destination, because `backupFileName` is only
    // precise to the second: the second truncates the first's partial file, and the first
    // — having already read its own container back — renames whatever is there to the
    // final name. That leaves a file with a backup's name that no restore can open, and
    // `readStatus` dates a backup from the stamp in its filename, so the next launch would
    // trust it and skip the retry for another 20 hours.
    const first = runBackup(f.ctx, now)
    const second = runBackup(f.ctx, now)

    // Identity, not equality: the second caller is handed the first run rather than a
    // second one that happens to produce the same answer.
    expect(second).toBe(first)

    await first

    const written = readdirSync(f.backupDir).filter((name) => name.endsWith('.vbbackup'))
    expect(written).toHaveLength(1)

    // And that file is a backup, not merely a file with a backup's name. Identity above
    // pins the mechanism; this pins the guarantee — the interleaving the gate rules out
    // would have left the first run renaming the second's truncated partial file to this
    // name, and a truncated container cannot be read back or authenticated.
    const members = await readContainer(join(f.backupDir, written[0]!), PASSPHRASE)
    expect(members.map((member) => member.name)).toContain('manifest.json')

    f.repo.close()
  })
})

describe('readStatus', () => {
  it('reports the newest backup and the count', async () => {
    const f = fixture()
    await runBackup(f.ctx, new Date('2026-09-21T14:30:05Z'))

    const status = await readStatus(f.ctx, new Date('2026-09-21T14:30:06Z'))

    expect(status.backupCount).toBe(1)
    // The stamp from the filename, not the file's mtime. Under mtime this value
    // would be the wall clock at the moment the test ran; asserting the exact
    // instant runBackup was handed is what proves the timestamp survives a copy
    // to an external drive and back.
    expect(status.lastBackupAt).toBe('2026-09-21T14:30:05.000Z')
    expect(status.hasPassphrase).toBe(true)
    expect(status.firstRun).toBe(false)
    f.repo.close()
  })

  it('reports no backup at all on a fresh machine', async () => {
    const f = fixture()
    const status = await readStatus(f.ctx)

    expect(status.lastBackupAt).toBeNull()
    expect(status.backupCount).toBe(0)
    f.repo.close()
  })

  it('survives a backup whose filename stamp is not a real date', async () => {
    const f = fixture()
    // Shape-valid but range-invalid: the pattern accepts it, and new Date() turns it
    // into an Invalid Date whose toISOString() throws. One hand-renamed file in the
    // backup folder must not take the whole status call down.
    writeFileSync(join(f.backupDir, 'vapebar-2026-13-45T990000.vbbackup'), 'x')

    const status = await readStatus(f.ctx)

    expect(status.lastBackupAt).toBeNull()
    expect(status.backupCount).toBe(1)
    f.repo.close()
  })

  it('ignores a backup stamped ahead of the clock, and still reports the real one behind it', async () => {
    const f = fixture()
    await runBackup(f.ctx, new Date('2026-09-19T06:00:00Z'))
    // A clock that ran fast. The file is a real backup; its name is a date this machine cannot
    // have reached yet. Taken as the newest it would make the age negative, and a negative age
    // reaches neither the run threshold nor the stale warning.
    writeFileSync(join(f.backupDir, 'vapebar-2099-01-01T000000.vbbackup'), 'from a fast clock')

    const status = await readStatus(f.ctx, new Date('2026-09-21T12:00:00Z'))

    expect(status.lastBackupAt).toBe('2026-09-19T06:00:00.000Z')
    f.repo.close()
  })

  it('reports no backup, and one due, when the only one is stamped ahead of the clock', async () => {
    const f = fixture()
    writeFileSync(join(f.backupDir, 'vapebar-2099-01-01T000000.vbbackup'), 'from a fast clock')
    const now = new Date('2026-09-21T12:00:00Z')

    const status = await readStatus(f.ctx, now)

    expect(status.lastBackupAt).toBeNull()
    // The consequence, which is the point of the whole change: the schedule runs and the card
    // warns, rather than the office silently never being backed up again.
    expect(shouldRunBackup(status, now)).toBe(true)
    f.repo.close()
  })
})

describe('shouldRunBackup', () => {
  const now = new Date('2026-09-21T14:00:00Z')

  it('runs when there has never been a backup', () => {
    expect(shouldRunBackup({ lastBackupAt: null } as never, now)).toBe(true)
  })

  it('does not run again the same morning', () => {
    expect(shouldRunBackup({ lastBackupAt: '2026-09-21T06:00:00Z' } as never, now)).toBe(false)
  })

  it('runs after a missed night', () => {
    expect(shouldRunBackup({ lastBackupAt: '2026-09-19T18:00:00Z' } as never, now)).toBe(true)
  })
})

describe('isBackupStale', () => {
  const now = new Date('2026-09-21T14:00:00Z')

  it('is true when nothing has ever been backed up', () => {
    expect(isBackupStale({ lastBackupAt: null } as never, now)).toBe(true)
  })

  it('is false for a backup taken this morning', () => {
    expect(isBackupStale({ lastBackupAt: '2026-09-21T06:00:00Z' } as never, now)).toBe(false)
  })

  it('is true once a day has passed', () => {
    expect(isBackupStale({ lastBackupAt: '2026-09-20T06:00:00Z' } as never, now)).toBe(true)
  })
})

describe('describeLastBackup', () => {
  const now = new Date('2026-09-21T12:00:00Z')
  const at = (hoursAgo: number): string =>
    new Date(now.getTime() - hoursAgo * 60 * 60 * 1000).toISOString()

  it('says no backup has been taken when there is none', () => {
    expect(describeLastBackup({ lastBackupAt: null }, now)).toBe('No backup has been taken yet.')
  })

  it('says "less than an hour" until a full hour has passed', () => {
    expect(describeLastBackup({ lastBackupAt: at(0.5) }, now)).toBe(
      'Last backup: less than an hour ago.'
    )
  })

  it('says "1 hour" at exactly one hour, not "1 hours"', () => {
    expect(describeLastBackup({ lastBackupAt: at(1) }, now)).toBe('Last backup: 1 hour ago.')
  })

  it('truncates the hour count rather than rounding it', () => {
    expect(describeLastBackup({ lastBackupAt: at(1.5) }, now)).toBe('Last backup: 1 hour ago.')
  })

  it('counts whole hours up to the day boundary', () => {
    expect(describeLastBackup({ lastBackupAt: at(23) }, now)).toBe('Last backup: 23 hours ago.')
  })

  it('says "1 day" from a day to just under two, not "1 days"', () => {
    expect(describeLastBackup({ lastBackupAt: at(24) }, now)).toBe('Last backup: 1 day ago.')
    expect(describeLastBackup({ lastBackupAt: at(25) }, now)).toBe('Last backup: 1 day ago.')
    expect(describeLastBackup({ lastBackupAt: at(47) }, now)).toBe('Last backup: 1 day ago.')
  })

  it('counts whole days past that', () => {
    expect(describeLastBackup({ lastBackupAt: at(48) }, now)).toBe('Last backup: 2 days ago.')
    expect(describeLastBackup({ lastBackupAt: at(72) }, now)).toBe('Last backup: 3 days ago.')
  })
})
