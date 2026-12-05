import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { open, readFile, readdir, rename, rm, stat, unlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { ageInHours } from '../../shared/backup-staleness'
import type { BackupStatus } from '../../shared/types'
import { readContainer, writeContainer, KEY_MEMBER, type BackupMember } from './backup-format'
import { isSafeImageName } from '../core/images'
import type { Ledger } from '../core/connection'
import { readSettings } from '../core/settings'

/**
 * Running a backup, and reporting on the last one.
 *
 * This module deliberately imports nothing from `electron`; every path it needs is
 * passed in, which keeps it runnable under plain Node in tests.
 */

const BACKUP_EXTENSION = '.vbbackup'
const FILE_PREFIX = 'vapebar-'

/**
 * The name of the database member inside a container.
 *
 * Named once because three places have to agree on it: the member `planMembers` writes, the
 * `database` field it records in the manifest, and the member `restoreBackup` looks for. Written
 * out three times, a change to any one of them would leave the other two behind — and the failure
 * would be a good backup that restore refuses, which is the worst possible time to find out.
 */
const DATABASE_MEMBER = 'items.db'

/** The scratch snapshots `runBackup` makes, and how old one must be to be swept. */
const SCRATCH_PREFIX = 'bm-snapshot-'
const SCRATCH_EXTENSION = '.db'
const SCRATCH_MAX_AGE_MS = 60 * 60 * 1000

/** Run a backup when the newest one is older than this. */
const RUN_AFTER_HOURS = 20

export interface BackupContext {
  dbPath: string
  billsDir: string
  settingsPath: string
  repo: Ledger
  /** True when this machine had no database before this launch. */
  firstRun: boolean
  getPassphrase(): string | null
  /**
   * The ledger key, so the container can carry it to the machine that will open the ledger.
   *
   * A spare machine's keystore is its own, so without the key what a restore leaves there is a
   * database nothing can read — the restore reports success and the office finds out months
   * later. Required, not optional: while it could be left out, a container could be stamped
   * version 2 and still carry no key member, because the version is written unconditionally and
   * this member is not. "Version 2" would then not mean "carries a key", the reader's only signal
   * would be the member name, and `restoreBackup` would report success over a ledger nothing on
   * the restoring machine could open. Making it required is the compile-time pin that stops that
   * container being written at all, which is why the run that left it optional was the wrong run
   * to demand it in.
   */
  dbKeyHex: string
  /** Set by the caller when a backup fails, so the banner survives until it succeeds. */
  lastError: string | null
}

/** `vapebar-2026-09-21T143005.vbbackup` — sorts chronologically as text, safe on Windows. */
export function backupFileName(now: Date): string {
  const stamp = now.toISOString().slice(0, 19).replace(/:/g, '')
  return `${FILE_PREFIX}${stamp}${BACKUP_EXTENSION}`
}

/**
 * The instant a backup was written, read from the stamp in its own filename.
 *
 * Deliberately not the file's mtime. These backups are copied to an external drive
 * and back, and a copy resets mtime — so every file in the folder would report as
 * "just now", the app would believe it had a fresh backup when the newest one was
 * days old, and it would suppress the next 20 hours of scheduled backups. The stamp
 * is written once at backup time and survives the round trip.
 */
function backupInstant(fileName: string): Date | null {
  const stamp = fileName.slice(FILE_PREFIX.length, fileName.length - BACKUP_EXTENSION.length)
  const parts = /^(\d{4}-\d{2}-\d{2})T(\d{2})(\d{2})(\d{2})$/.exec(stamp)
  if (!parts) return null
  // The regex checks the shape, not the range: "2026-13-45T990000" matches it and
  // parses to an Invalid Date, on which toISOString() throws a RangeError — which
  // would make the whole status call reject because of one hand-renamed file.
  const instant = new Date(`${parts[1]}T${parts[2]}:${parts[3]}:${parts[4]}Z`)
  return Number.isNaN(instant.getTime()) ? null : instant
}

interface PlannedMember {
  name: string
  read(): Promise<Buffer>
}

/**
 * The image files in the bills directory, in a stable order.
 *
 * A missing directory is the one legitimate reason to come back empty: the office has
 * not scanned anything yet. Every other failure — permissions, a file where the
 * directory should be — is rethrown, because treating it as "no images" would produce
 * a backup that reports success while holding none of the bills, and nothing would
 * surface until the day someone tried to restore one.
 */
async function listImages(billsDir: string): Promise<string[]> {
  try {
    return (await readdir(billsDir)).filter(isSafeImageName).sort()
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
}

/**
 * The members of a backup, in the order they are written.
 *
 * The database is snapshotted into `scratch`, a path the caller owns and deletes on
 * every path — including the one where this function never returns, because the
 * snapshot failed after creating the file. Cleaning it up in here would miss exactly
 * that case, which is the leak this parameter exists to close. The snapshot is taken
 * eagerly rather than inside the database member's `read()` so a failure leaves no
 * half-written container behind, and the images are listed before it so an unreadable
 * bills directory fails before any of that work.
 */
async function planMembers(
  ctx: BackupContext,
  scratch: string,
  now: Date
): Promise<PlannedMember[]> {
  const images = await listImages(ctx.billsDir)

  ctx.repo.snapshotTo(scratch)

  const manifest = Buffer.from(
    JSON.stringify({ createdAt: now.toISOString(), database: DATABASE_MEMBER, images }, null, 2),
    'utf8'
  )

  const plan: PlannedMember[] = [
    { name: 'manifest.json', read: async () => manifest },
    { name: DATABASE_MEMBER, read: () => readFile(scratch) }
  ]

  // Always written, and after the database. A version 1 container has no key member and still
  // restores; nothing writes one, which is the point of `dbKeyHex` being required.
  //
  // Decoded here rather than inside `read()`, so a key that is not a key fails before the
  // container has been opened. `Buffer.from` reads hex only as far as it can: junk becomes a
  // short member, or an empty one, and the read-back compares member names — so a backup
  // holding no key at all would be reported as a success and refused by `adopt` months later,
  // on the cold spare. The two tests below are `isKeyHex`'s written out, because that one lives
  // in `db-key.ts` and importing it would drag `electron` into this module. Both halves are
  // needed and neither implies the other: the round trip catches junk, and the length catches
  // `'ab'` — valid hex that round-trips perfectly and is still not a key.
  const dbKeyHex = ctx.dbKeyHex
  const key = Buffer.from(dbKeyHex, 'hex')
  if (dbKeyHex.length !== 64 || key.toString('hex') !== dbKeyHex) {
    throw new Error('The ledger key is not a key, so the backup was not written.')
  }
  plan.push({ name: KEY_MEMBER, read: async () => key })

  for (const image of images) {
    plan.push({
      name: `bills/${image}`,
      read: () => readFile(join(ctx.billsDir, image))
    })
  }

  return plan
}

async function* stream(plan: PlannedMember[]): AsyncIterable<BackupMember> {
  for (const member of plan) {
    yield { name: member.name, data: await member.read() }
  }
}

function backupFiles(dir: string): Promise<string[]> {
  return readdir(dir)
    .then((names) =>
      names.filter((name) => name.startsWith(FILE_PREFIX) && name.endsWith(BACKUP_EXTENSION)).sort()
    )
    .catch(() => [] as string[])
}

/**
 * Removes scratch snapshots abandoned by an earlier run.
 *
 * A scratch file is a full copy of the database, and the `finally` in `performBackup`
 * does not run for a process that is simply gone. On a machine that loses power
 * mid-backup that is the ordinary case rather than the exotic one, and these files would
 * otherwise sit in the temp directory forever — Windows never clears `%TEMP%` for them,
 * so every power cut during a backup would leave one more readable copy of the ledger on
 * the disk.
 *
 * The next backup to run clears them. After a power cut that is the launch catch-up: a
 * backup that was killed never recorded itself as one, so the next launch finds a backup
 * overdue and runs this. Worst case — the machine is switched off before the drive is
 * plugged back in — the file waits until the launch that can finally complete a backup,
 * which is a bounded wait rather than the permanent one it would otherwise be.
 *
 * Only files older than an hour are removed, so a backup running right now cannot have
 * its own snapshot deleted out from under it. An hour is far longer than any backup that
 * is still alive: one that has held its snapshot longer than that has already failed.
 * ponytail: the age test is the heuristic half, and `runBackup`'s single-flight gate is
 * what makes it safe within this process — no second run can exist here to be swept. It
 * stays because that gate is per-process: a second copy of the app on this machine shares
 * this temp directory and is not covered, and closing that needs a lock file or a
 * per-install subdirectory rather than a flag.
 */
async function sweepScratch(): Promise<void> {
  const dir = tmpdir()
  const names = await readdir(dir).catch(() => [] as string[])

  for (const name of names) {
    if (!name.startsWith(SCRATCH_PREFIX) || !name.endsWith(SCRATCH_EXTENSION)) continue

    const path = join(dir, name)
    // A file that vanished between the listing and the stat is already gone; anything
    // else we cannot stat is not ours to guess at, so it is left alone.
    const age = await stat(path)
      .then((stats) => Date.now() - stats.mtimeMs)
      .catch(() => null)
    if (age !== null && age > SCRATCH_MAX_AGE_MS) {
      await rm(path, { force: true }).catch(() => {})
    }
  }
}

let inFlight: Promise<{ path: string }> | null = null

/**
 * Runs a backup, or joins the one already running.
 *
 * Two runs at once would share both the `.part` path and the destination, because
 * `backupFileName` is only precise to the second. The second run would truncate the
 * first's partial file, and the first — having already read its own container back and
 * found it good — would then rename whatever was in that file to the final name. The
 * result is a file with a backup's name, in the backup folder, that no restore can open;
 * and because `readStatus` dates a backup from the stamp in its filename, the next launch
 * reads it as a fresh success and suppresses the retry for another 20 hours. A backup
 * that is quietly not a backup is the failure this whole feature exists to prevent, so the
 * second caller joins the first run rather than starting a second.
 *
 * The window is narrow — it needs two invocations inside one second, which is a click
 * landing on the hourly tick — and the damage is not: the file it leaves behind is
 * counted as a good backup by everything that looks at it, and is discovered on the day
 * someone tries to restore from it.
 *
 * A joiner's `now` is discarded: it is handed the running backup's path rather than one of
 * its own. That is the point of joining — one backup was asked for, and there is one — but
 * it means a caller that passes an instant and reads the result back must not assume the
 * stamp it gets is the one it sent.
 *
 * ponytail: no timeout, and that is the ceiling of this gate rather than an oversight. A
 * run whose filesystem call never returns — plausible here, where the backup folder is a
 * removable drive on a machine that loses power — hands every later caller the same
 * pending promise, so backups stop until the app restarts. A timeout would be worse: it
 * would start a fresh run while the old one was still alive, reopening the exact window
 * this gate closes, and neither `fs.promises` nor the driver offers cancellation to hang
 * one on. It is survivable because it is not silent — `readStatus` keeps reporting the
 * last real backup, so the card's stale warning fires — and a restart clears the gate.
 */
export function runBackup(ctx: BackupContext, now: Date = new Date()): Promise<{ path: string }> {
  if (inFlight) return inFlight
  inFlight = performBackup(ctx, now).finally(() => {
    // Cleared in the promise chain rather than after an `await`, so the gate is open
    // again by the time any caller awaiting this run resumes.
    inFlight = null
  })
  return inFlight
}

/**
 * Writes a backup and prunes old ones.
 *
 * The file is read back and its member list compared against what was written. A
 * backup that cannot be read is not a backup, and finding that out now rather than
 * on the day the host dies is the entire point of the exercise.
 *
 * The sweep runs first, before anything can decide this call has no work to do. A
 * launch that cannot back up at all — no folder chosen, no passphrase, a settings file
 * it cannot read — is the launch most likely to be following a power cut, and the
 * abandoned snapshot is still sitting in the temp directory. Tidying up must
 * not be conditional on the tidying-up launch being in good order.
 */
async function performBackup(ctx: BackupContext, now: Date): Promise<{ path: string }> {
  await sweepScratch()

  const settings = readSettings(ctx.settingsPath)
  if (!settings.backupDir) {
    throw new Error('No backup folder has been chosen yet.')
  }

  const passphrase = ctx.getPassphrase()
  if (!passphrase) {
    throw new Error('No backup passphrase has been set yet.')
  }

  const destination = join(settings.backupDir, backupFileName(now))
  // Written under a name that is not yet a backup, and renamed only once the read-back
  // has passed. A failure partway through would otherwise leave a truncated file at
  // the real name — which the next launch would read as a fresh, successful backup and
  // which would suppress the retry for another 20 hours. The ".part" suffix also keeps
  // the partial file out of `backupFiles`, so it is never counted or pruned.
  const partial = `${destination}.part`
  // The scratch path is made here, not inside `planMembers`, so that the `finally`
  // below also covers the snapshot itself. The driver writes into that file as it
  // copies, so a snapshot that fails partway has already put a full copy of the
  // database on disk. That copy is encrypted now, but it is wrapped under a key the
  // same user account can unwrap, so a failure here still leaves a whole ledger in
  // tmpdir() — the same leak as a failed write, on a trigger the write's own cleanup
  // never sees.
  const scratch = join(tmpdir(), `${SCRATCH_PREFIX}${randomUUID()}${SCRATCH_EXTENSION}`)

  try {
    const plan = await planMembers(ctx, scratch, now)

    await writeContainer(partial, stream(plan), passphrase)

    const readBack = await readContainer(partial, passphrase)
    const written = plan.map((member) => member.name)
    const found = readBack.map((member) => member.name)
    if (written.length !== found.length || written.some((name, index) => name !== found[index])) {
      throw new Error('The backup was written but could not be read back correctly.')
    }

    await rename(partial, destination)
  } catch (error) {
    await rm(partial, { force: true }).catch(() => {})
    throw error
  } finally {
    // The scratch file is a full copy of the database. It must not outlive
    // this call on any path: not the write that never started because the drive was
    // unplugged, and not the snapshot that failed after creating the file. `force`
    // covers the ordinary case where the snapshot never got far enough to make one.
    await rm(scratch, { force: true }).catch(() => {})
  }

  const existing = await backupFiles(settings.backupDir)
  for (const stale of existing.slice(0, Math.max(0, existing.length - settings.backupRetention))) {
    await unlink(join(settings.backupDir, stale)).catch(() => {})
  }

  return { path: destination }
}

/**
 * Rebuilds a data directory from a backup container.
 *
 * Everything is decrypted and checked before anything is written, so a wrong
 * passphrase or a damaged file leaves no half-restored ledger behind, and the
 * running app's database is closed only after the container has been read, the
 * ledger staged and every image written — so the refusals a person can cause
 * leave a working application behind, not a closed database. The two steps that
 * follow the close are ordered so that only the last of them can leave the
 * machine without the key to the ledger it still has; the key member below says why.
 *
 * The database is staged beside its destination and swapped in last, after every
 * member has been written. Writing straight over `dbPath` would mean a failure
 * partway — a full disk, or the power cut this office gets — leaves a truncated file
 * where the live database used to be, and an app that cannot start far enough to
 * offer the restore again. That is the one failure this function must not have.
 *
 * `adoptKey` is where a `db-key.bin` member goes: this machine's store, which is a
 * different one from the machine that wrote the backup. Passed in as a callback rather than
 * imported so this module stays free of `electron`, exactly as every other path it needs is.
 */
export async function restoreBackup(
  containerPath: string,
  passphrase: string,
  dbPath: string,
  billsDir: string,
  beforeWrite?: () => void,
  adoptKey?: (hex: string) => void
): Promise<{ images: number; skipped: string[] }> {
  const members = await readContainer(containerPath, passphrase)

  const database = members.find((member) => member.name === DATABASE_MEMBER)
  if (!database) {
    throw new Error('That backup does not contain a database.')
  }

  // Read here and handed over further down, so nothing is written — and, more to the point,
  // nothing is stashed on this machine — until the whole container has been read and checked.
  // Absent in a container from before version 2, which has no key to re-wrap and restores
  // exactly as it always did.
  const keyMember = members.find((member) => member.name === KEY_MEMBER)
  if (keyMember && !adoptKey) {
    // Not a damaged file: the caller wired a restore that has nowhere to put the key. Left to
    // itself this would carry on and die at the non-null assertion below — "adoptKey is not a
    // function", a TypeError naming a function that does not exist, thrown after the ledger has
    // been staged, and saying nothing about what is actually wrong with the restore that was
    // wired. Refusing here names it, and names it before anything has been written.
    throw new Error(
      'That backup carries the ledger key, and this restore was not given a keystore to adopt it into.'
    )
  }

  mkdirSync(dirname(dbPath), { recursive: true })
  mkdirSync(billsDir, { recursive: true })

  const staged = `${dbPath}.restoring`

  let images = 0
  const skipped: string[] = []
  try {
    // Through a handle, so it can be synced before the rename below. The rename is the moment
    // this becomes the live ledger, and a rename that outlives its data leaves a truncated
    // database where the office's only copy used to be.
    const stagedFile = await open(staged, 'w')
    try {
      await stagedFile.writeFile(database.data)
      await stagedFile.sync()
    } finally {
      await stagedFile.close()
    }

    for (const member of members) {
      if (!member.name.startsWith('bills/')) continue
      const name = member.name.slice('bills/'.length)
      // A crafted container must not be able to write outside the bills directory.
      if (!isSafeImageName(name)) {
        skipped.push(name)
        continue
      }
      writeFileSync(join(billsDir, name), member.data)
      images += 1
    }

    // The database stays open for all of the slow work, and is closed here, after the ledger is
    // staged and every image written: the failures a person actually causes — a mistyped
    // passphrase, the wrong file — are all behind us by now, and they leave a working
    // application behind rather than a closed database.
    beforeWrite?.()

    // The key goes in after the close and immediately before the swap, because adopting it is
    // what destroys the key this machine already holds. Every step after an adopt is a step
    // that can leave the machine holding a key to a ledger that is not the one on its disk: its
    // own database still at `dbPath`, sealed under a key that no longer exists anywhere, and
    // nothing here able to read it until someone re-runs the restore. Placed here, only the
    // rename follows it, and a failure anywhere earlier leaves the keystore exactly as it was —
    // which is what lets this machine go on opening its own ledger.
    //
    // One window is left, and it is the rename itself: a failure there, or a power cut in that
    // single step, leaves the new key over the old ledger, so this machine opens neither until
    // the restore is run again from the same container. Nothing here can close it — the store
    // and the ledger are two files and no order of two writes is atomic — but it is one syscall
    // wide rather than the length of a database close.
    //
    // The cost is on the one path where the store refuses the key: the database has already
    // been closed, so the app is left with a closed connection over intact data, cleared by a
    // restart, rather than with its own key destroyed. `adopt` wraps and renames in one step, so
    // a store that fails mid-write keeps the key it already had. The bytes travel as 32 raw
    // bytes and are handed over as the 64 hex characters the store deals in; `adopt` is what
    // rejects anything that is not a key.
    if (keyMember) adoptKey!(keyMember.data.toString('hex'))

    // Last of all, so the window in which the app has no database is that write and one rename.
    renameSync(staged, dbPath)
  } catch (error) {
    rmSync(staged, { force: true })
    throw error
  }

  // Handed back rather than thrown: the restore has succeeded for everything else, and
  // on this function's one bad day a partial ledger is worth far more than none. The
  // caller is what turns this into something the clerk sees.
  return { images, skipped }
}

export async function readStatus(
  ctx: BackupContext,
  now: Date = new Date()
): Promise<BackupStatus> {
  const settings = readSettings(ctx.settingsPath)
  const files = settings.backupDir ? await backupFiles(settings.backupDir) : []

  // Newest first, skipping any stamp ahead of the clock. The app is offline by design, so
  // nothing corrects this machine's clock: a dead battery or a date set wrong during setup
  // can leave a backup stamped in the future, and `backupInstant` accepts it — it is a
  // well-formed date, it is simply not one this machine could have written. Reported as the
  // newest backup it inverts the whole schedule: the age comes out negative, `shouldRunBackup`
  // never fires and `isBackupStale` never warns, so one bad clock silently ends every future
  // backup and the warning that would have said so.
  //
  // Skipped rather than reported-and-clamped, and the search continues backwards: when a real
  // backup sits behind the bogus name, the card should say how old that one is rather than
  // claim the office has never backed up.
  let lastBackupAt: string | null = null
  for (let index = files.length - 1; index >= 0; index -= 1) {
    const instant = backupInstant(files[index]!)
    if (!instant || instant.getTime() > now.getTime()) continue
    lastBackupAt = instant.toISOString()
    break
  }

  return {
    firstRun: ctx.firstRun,
    backupDir: settings.backupDir,
    lastBackupAt,
    backupCount: files.length,
    hasPassphrase: ctx.getPassphrase() !== null,
    lastError: ctx.lastError
  }
}

/** True when a backup is due: never run, or the last one is old enough. */
export function shouldRunBackup(status: Pick<BackupStatus, 'lastBackupAt'>, now: Date): boolean {
  if (!status.lastBackupAt) return true
  return ageInHours(status.lastBackupAt, now) >= RUN_AFTER_HOURS
}
