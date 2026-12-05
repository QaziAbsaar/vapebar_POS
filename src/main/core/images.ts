import { randomUUID } from 'node:crypto'
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync
} from 'node:fs'
import { extname, join } from 'node:path'
import { decryptImage, encryptImage } from './image-crypto'

/**
 * Copies bill images into the app's private bills directory.
 *
 * Only the bare filename is ever returned or persisted; the absolute directory
 * is supplied by the caller at call time.
 */

const ALLOWED_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif', '.bmp'])

/** Uploads above this size are rejected with a readable message rather than silently copied. */
const MAX_IMAGE_BYTES = 25 * 1024 * 1024

/** True when `name` is a bare filename safe to join onto the bills directory. */
export function isSafeImageName(name: unknown): name is string {
  return (
    typeof name === 'string' &&
    name.length > 0 &&
    name.length <= 255 &&
    !name.includes('/') &&
    !name.includes('\\') &&
    name !== '.' &&
    name !== '..'
  )
}

export function ensureBillsDir(billsDir: string): string {
  mkdirSync(billsDir, { recursive: true })
  return billsDir
}

/**
 * Copies the user's chosen image into `billsDir` under a fresh UUID name, sealed.
 *
 * Returns the basename to store in the database. A copy is made rather than a
 * reference held, so the record survives the user moving or deleting the original.
 * It is sealed on the way in — not at rest and then encrypted later — so there is
 * never a window in which a scan sits on disk in the clear.
 */
export function importBillImage(sourcePath: string, billsDir: string, key: Buffer): string {
  if (!sourcePath || !existsSync(sourcePath)) {
    throw new Error('That image file could not be found. Please choose it again.')
  }

  const extension = extname(sourcePath).toLowerCase()
  if (!ALLOWED_EXTENSIONS.has(extension)) {
    throw new Error('Please choose a JPG, PNG, WEBP, GIF, or BMP image.')
  }

  const { size } = statSync(sourcePath)
  if (size > MAX_IMAGE_BYTES) {
    throw new Error('That image is larger than 25 MB. Please choose a smaller one.')
  }

  ensureBillsDir(billsDir)
  const fileName = `${randomUUID()}${extension}`
  writeFileSync(join(billsDir, fileName), encryptImage(readFileSync(sourcePath), key))
  return fileName
}

/**
 * Reads a stored bill image and returns its original bytes.
 *
 * Throws when the name is unsafe or the file will not open. Callers surface this as a
 * missing image rather than as an error, because a bill whose scan cannot be read is
 * still a bill.
 */
export function readBillImage(imageName: string, billsDir: string, key: Buffer): Buffer {
  if (!isSafeImageName(imageName)) {
    throw new Error('That bill image name is not valid.')
  }
  return decryptImage(readFileSync(join(billsDir, imageName)), key)
}

/**
 * The first bytes of every image format `importBillImage` accepts.
 *
 * These are the whole of the sweep's decision: a file that begins with one of them is a plaintext
 * scan and is sealed, and anything else is left exactly as it is. Nothing else is asked, and nothing
 * else has to be — see `encryptExistingImages` for why the tag's position makes that safe.
 *
 * Exported so that the assertion — the seal tag matches no head here — is made against this list
 * rather than against a copy of it in a test, which is the copy that would drift.
 */
export const IMAGE_HEADS: Buffer[] = [
  Buffer.from([0xff, 0xd8, 0xff]), // .jpg, .jpeg
  Buffer.from('89504e470d0a1a0a', 'hex'), // .png
  Buffer.from('GIF8', 'latin1'), // .gif
  Buffer.from('RIFF', 'latin1'), // .webp
  Buffer.from('BM', 'latin1') // .bmp
]

/** How many bytes of a file are needed to test it against every head above: PNG's eight are longest. */
const IMAGE_HEAD_BYTES = 8

/**
 * True when this file's leading bytes are one of the image formats above.
 *
 * Opens the file and reads eight bytes rather than reading it whole: the sweep runs on every launch,
 * and a year of bills is gigabytes that must not travel through memory to answer this.
 *
 * Throws when the file cannot be opened or read, and catches nothing itself: the sweep's per-file
 * `try` is the one place that decides what an unopenable file means, and a second `try` here would be
 * a second answer to the same question — one that nothing can provoke, since it would only ever see
 * what the outer one sees. A file that cannot be opened is the ordinary case on the office's Windows
 * host (an antivirus holding it, or an image viewer), and it is skipped exactly like one that cannot
 * be read. A short read needs no handling at all: it does not throw, and every comparison below is
 * length-checked, so a file shorter than eight bytes is classified by what it does have — a
 * zero-length file by nothing, and it matches no head.
 */
function startsLikePlaintextImage(path: string): boolean {
  const head = Buffer.alloc(IMAGE_HEAD_BYTES)
  const fd = openSync(path, 'r')
  let read: number
  try {
    read = readSync(fd, head, 0, head.length, 0)
  } finally {
    closeSync(fd)
  }

  return IMAGE_HEADS.some(
    (magic) => read >= magic.length && head.subarray(0, magic.length).equals(magic)
  )
}

/**
 * Replaces `path` with `sealed`, atomically.
 *
 * Written beside the target and renamed over it, the pattern `backup.ts` and the database
 * migration both use. The write it replaces truncated the scan before writing the sealed bytes, so
 * a torn write — a power cut, which this office gets — left neither the original nor the sealed
 * copy. The temporary holds sealed bytes and is in the same directory, so the rename is a rename
 * and not a copy across filesystems.
 *
 * ponytail: a crash inside the rename leaves one `<name>.sealing` file behind. It holds ciphertext
 * and carries the sealed tag, so it leaks nothing, the next pass sees a sealed file and leaves it,
 * and the next successful seal of the same image reuses the name. Sweeping it is not worth a
 * directory scan.
 */
function sealAtomically(path: string, sealed: Buffer): void {
  const temp = `${path}.sealing`
  try {
    writeFileSync(temp, sealed)
    renameSync(temp, path)
  } catch (error) {
    rmSync(temp, { force: true })
    throw error
  }
}

/** What one sweep did. */
export interface ImageSweep {
  /** How many plaintext scans it sealed. */
  sealed: number
  /**
   * How many files it tried to seal and could not, because it could not open, read or replace them.
   *
   * Left exactly as they were, and retried next launch. Counted because `sealed: 0` is otherwise the
   * same answer for a directory with nothing to do and for a sweep whose every file failed inside the
   * per-file `try` below — and the second of those is every one of the office's scans staying in the
   * clear. This is the field a launch reports, and the one Task 8's securing screen reads.
   */
  skipped: number
}

/**
 * Seals every plaintext image still in the bills directory.
 *
 * Runs on every launch, not once on the upgrade that introduces encryption. `migrateToEncrypted`
 * answers `'not-needed'` both for a fresh machine and for a database already encrypted, so a gate
 * on "the migration just ran" would never sweep again — and a launch killed partway through the
 * sweep, which is the ordinary case on a machine that loses power, would leave the rest of the
 * scans in the clear permanently and silently. Deciding per file instead closes that window: the
 * next launch finishes the job.
 *
 * The decision is on the file's own head and on nothing else:
 *
 * - head is an image magic — a plaintext scan, so it is sealed.
 * - anything else — left alone. Every sealed file lands here, because the tag at its front matches
 *   no head above; so does a damaged file, and so does a mislabeled attachment that is not an image
 *   at all. Nothing is asked about such a file, and nothing is read beyond its eight bytes.
 *
 * **What keeps a sealed file from being sealed a second time is where the tag sits, not a test of
 * it.** `encryptImage` writes `BILLIMG\x01` at the front of every sealed file, and those eight bytes
 * match none of the heads above — so a sealed file's head is never an image magic, whatever key it
 * was sealed under and whatever its initialisation vector happens to look like. This used to be a
 * branch that asked the cipher instead, to tell a file sealed under this machine's key from one
 * sealed under a key it no longer holds. That answer never decided whether to write; it only filled
 * a report nothing reads, at the cost of a full GCM pass over every sealed file on every launch —
 * measured at 266–298 ms for 200 x 800 KiB on this host, and minutes at the office's 5000 bills on a
 * slow disk, all of it synchronously before the first handler can answer. The tag gives the same
 * safety for nothing, so the question is not asked.
 *
 * **A file sealed before the tag existed is not defended against, and this function cannot defend
 * against it.** Commits earlier on this branch wrote `iv | tag | ciphertext` with no tag, so such a
 * file's head is its random initialisation vector — and one IV in 65536 begins `BM`, which is the
 * whole of BMP's magic. The sweep classifies that file as a plaintext scan, seals it a second time,
 * and the key it was sealed under then gets "That bill image could not be read." The second seal
 * nests the scan inside the first rather than destroying it — unwrapping with this machine's key
 * gets the pre-fix blob back, and unwrapping that with the key it was sealed under still gets the
 * scan (measured) — so what is lost is the app's ability to read the scan normally, and the nest
 * itself once this machine's key is gone. It is accepted rather than narrowed because the only way
 * to detect such a file is to ask the cipher whether it already opens under this key, which is the
 * full read that was just removed, and that ask answers *no* for exactly the file worth catching —
 * one sealed under a key this machine does not hold. It is unreachable in the field: the branch is
 * unreleased, no build of it ever sealed an image without the tag outside a throwaway user-data
 * directory, and the office's bills directory is empty.
 *
 * Returns what it did. One file it could not seal is left as it was and tried again on the next
 * launch — which is why running this every launch costs eight bytes per file rather than the file.
 */
export function encryptExistingImages(billsDir: string, key: Buffer): ImageSweep {
  if (!existsSync(billsDir)) return { sealed: 0, skipped: 0 }

  // `withFileTypes` rather than a `statSync` per entry, and `isFile` rather than the name
  // guard alone: a directory named like an image passes `isSafeImageName`, and reading it
  // raises EISDIR, which would end the sweep with every later image still plaintext.
  const names = readdirSync(billsDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && isSafeImageName(entry.name))
    .map((entry) => entry.name)
    .sort()

  let sealed = 0
  let skipped = 0
  for (const name of names) {
    const path = join(billsDir, name)

    // One `try` around the whole body, so that "one file must never end the sweep" is written down
    // once rather than per failure mode: a file that cannot be opened, cannot be read, or cannot be
    // written is one file left exactly as it was for the next launch. Deliberately not fatal: one
    // unwritable scan must not cost the office the whole ledger, and refusing them their bills is a
    // far worse trade than one file that stays readable.
    //
    // Counted, though, and that is the point of `skipped`: a swallow that leaves no trace turns every
    // file failing into the same `sealed: 0` a directory with nothing in it reports. The count is the
    // whole signal that the two are not the same.
    try {
      if (!startsLikePlaintextImage(path)) continue

      sealAtomically(path, encryptImage(readFileSync(path), key))
      sealed++
    } catch {
      skipped++
    }
  }
  return { sealed, skipped }
}

/**
 * Removes a bill image. Returns false when the file was already gone, which is
 * not an error worth surfacing — the row referencing it is being deleted anyway.
 */
export function deleteBillImage(imageName: string, billsDir: string): boolean {
  if (!isSafeImageName(imageName)) return false

  const target = join(billsDir, imageName)
  if (!existsSync(target)) return false

  try {
    unlinkSync(target)
    return true
  } catch {
    // A locked file should not block deleting the row; the stale image is harmless.
    return false
  }
}
