import { createCipheriv, randomBytes } from 'node:crypto'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  deleteBillImage,
  encryptExistingImages,
  ensureBillsDir,
  importBillImage,
  isSafeImageName,
  readBillImage
} from '../src/main/core/images'
import { MAGIC, decryptImage, deriveImageKey, encryptImage } from '../src/main/core/image-crypto'

/**
 * `decryptImage` is counted rather than stubbed: the sweep's decision in fix round 2 is the call it
 * does *not* make, and a call that does not happen leaves no trace in any return value. Everything
 * else stays real, so the fixtures below still build and open real sealed bytes.
 */
vi.mock('../src/main/core/image-crypto', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/main/core/image-crypto')>()
  return { ...actual, decryptImage: vi.fn(actual.decryptImage) }
})

/**
 * Every image is sealed under a key derived from the database key, so nothing here can
 * store or read an image without one. A fresh random key per call is the point: two
 * calls are two different ledgers, which is what the wrong-key tests rely on.
 */
const imageKey = (): Buffer => deriveImageKey(randomBytes(32).toString('hex'))

let workDir: string
let sourceDir: string
let billsDir: string

beforeEach(() => {
  workDir = mkdtempSync(join(tmpdir(), 'billmgr-bills-'))
  sourceDir = join(workDir, 'source')
  billsDir = join(workDir, 'bills')
  ensureBillsDir(sourceDir)
})

afterEach(() => {
  rmSync(workDir, { recursive: true, force: true })
})

function makeSourceImage(name: string, contents = 'fake-image-bytes'): string {
  const path = join(sourceDir, name)
  writeFileSync(path, contents)
  return path
}

/**
 * Plaintext image bytes: a real format head, then a marker the assertions can look for.
 *
 * The sweep decides on the file's leading bytes and on nothing else, so a fixture for it has to be an
 * image in the one respect that matters: its head. A buffer of text with `.png` on the end — what the
 * first version of these tests used — is skipped now, which is the correct behaviour and would have
 * made every one of them vacuously green.
 */
function plaintextImage(name: string, marker: string): Buffer {
  const magic = name.endsWith('.jpg')
    ? Buffer.from([0xff, 0xd8, 0xff])
    : Buffer.from('89504e470d0a1a0a', 'hex')
  return Buffer.concat([magic, Buffer.from(marker)])
}

describe('isSafeImageName', () => {
  it('accepts bare filenames', () => {
    expect(isSafeImageName('a1b2.jpg')).toBe(true)
    expect(isSafeImageName('with space.png')).toBe(true)
  })

  it('rejects anything that could escape the bills directory', () => {
    for (const bad of ['../secret.jpg', 'sub/dir.jpg', 'sub\\dir.jpg', '..', '.', '', null, 42]) {
      expect(isSafeImageName(bad)).toBe(false)
    }
  })
})

describe('importBillImage', () => {
  it('copies the image under a fresh name and returns the basename', () => {
    const source = makeSourceImage('receipt.jpg')
    const stored = importBillImage(source, billsDir, imageKey())

    expect(stored).toMatch(/^[0-9a-f-]{36}\.jpg$/)
    expect(isSafeImageName(stored)).toBe(true)
    expect(existsSync(join(billsDir, stored))).toBe(true)
  })

  it('gives two imports of the same file different names', () => {
    const source = makeSourceImage('receipt.jpg')
    const key = imageKey()

    expect(importBillImage(source, billsDir, key)).not.toBe(
      importBillImage(source, billsDir, key)
    )
  })

  it('keeps the original file untouched', () => {
    const source = makeSourceImage('receipt.jpg')
    importBillImage(source, billsDir, imageKey())

    expect(existsSync(source)).toBe(true)
  })

  it('normalises the extension of an uppercase filename', () => {
    const source = makeSourceImage('RECEIPT.JPG')
    expect(importBillImage(source, billsDir, imageKey())).toMatch(/\.jpg$/)
  })

  it('rejects unsupported file types', () => {
    const source = makeSourceImage('notes.txt')
    expect(() => importBillImage(source, billsDir, imageKey())).toThrow(/JPG, PNG, WEBP, GIF, or BMP/)
  })

  it('rejects a source that does not exist', () => {
    expect(() => importBillImage(join(sourceDir, 'ghost.jpg'), billsDir, imageKey())).toThrow(
      /could not be found/
    )
  })

  it('creates the bills directory if it is missing', () => {
    rmSync(billsDir, { recursive: true, force: true })
    const source = makeSourceImage('receipt.png')

    expect(() => importBillImage(source, billsDir, imageKey())).not.toThrow()
    expect(existsSync(billsDir)).toBe(true)
  })
})

describe('deleteBillImage', () => {
  it('removes a stored image and reports success', () => {
    const stored = importBillImage(makeSourceImage('receipt.jpg'), billsDir, imageKey())

    expect(deleteBillImage(stored, billsDir)).toBe(true)
    expect(existsSync(join(billsDir, stored))).toBe(false)
  })

  it('reports false for an already-missing file rather than throwing', () => {
    expect(deleteBillImage('never-existed.jpg', billsDir)).toBe(false)
  })

  it('refuses a traversal attempt and touches nothing outside the bills directory', () => {
    const outsider = makeSourceImage('outside.jpg')

    expect(deleteBillImage('../source/outside.jpg', billsDir)).toBe(false)
    expect(existsSync(outsider)).toBe(true)
  })
})

describe('encrypted bill images', () => {
  it('stores an imported image sealed, and reads back the original bytes', () => {
    const dir = mkdtempSync(join(tmpdir(), 'bm-bills-'))
    const source = join(dir, 'invoice.png')
    writeFileSync(source, Buffer.from('PNG-bytes-that-stand-in-for-a-scan'))
    const bills = join(dir, 'bills')
    const key = deriveImageKey(randomBytes(32).toString('hex'))

    const name = importBillImage(source, bills, key)

    const onDisk = readFileSync(join(bills, name))
    expect(onDisk.includes(Buffer.from('PNG-bytes'))).toBe(false)
    expect(readBillImage(name, bills, key).toString()).toBe('PNG-bytes-that-stand-in-for-a-scan')
  })

  it('throws rather than returning bytes when the key is wrong', () => {
    const dir = mkdtempSync(join(tmpdir(), 'bm-bills-'))
    const source = join(dir, 'invoice.png')
    writeFileSync(source, Buffer.from('a scan'))
    const bills = join(dir, 'bills')
    importBillImage(source, bills, deriveImageKey(randomBytes(32).toString('hex')))
    const name = readdirSync(bills)[0]!

    expect(() => readBillImage(name, bills, deriveImageKey(randomBytes(32).toString('hex')))).toThrow()
  })

  it('still rejects an unsafe image name before touching the disk', () => {
    const dir = mkdtempSync(join(tmpdir(), 'bm-bills-'))
    const key = deriveImageKey(randomBytes(32).toString('hex'))
    // The message, not just `toThrow()`: with the guard deleted the read below still
    // throws, from `readFileSync` failing to find '../items.db', so the bare assertion
    // was green while the traversal defence it names was gone. A name that is refused
    // by the guard and a name that merely does not exist must not look the same here.
    expect(() => readBillImage('../items.db', dir, key)).toThrow(
      'That bill image name is not valid.'
    )
    // And nothing outside the directory was opened on the way to that refusal.
    const outsider = join(dir, '..', 'outside.png')
    writeFileSync(outsider, Buffer.from('sealed elsewhere'))
    expect(() => readBillImage('../outside.png', dir, key)).toThrow(
      'That bill image name is not valid.'
    )
    expect(existsSync(outsider)).toBe(true)
  })

  it('encrypts every existing plaintext image, and reports how many', () => {
    const bills = mkdtempSync(join(tmpdir(), 'bm-bills-'))
    writeFileSync(join(bills, 'a.png'), plaintextImage('a.png', 'first scan'))
    writeFileSync(join(bills, 'b.jpg'), plaintextImage('b.jpg', 'second scan'))
    const key = deriveImageKey(randomBytes(32).toString('hex'))

    expect(encryptExistingImages(bills, key).sealed).toBe(2)

    expect(readFileSync(join(bills, 'a.png')).includes(Buffer.from('first scan'))).toBe(false)
    expect(readBillImage('a.png', bills, key).equals(plaintextImage('a.png', 'first scan'))).toBe(true)
    expect(readBillImage('b.jpg', bills, key).equals(plaintextImage('b.jpg', 'second scan'))).toBe(
      true
    )
  })

  it('seals every image even when a subdirectory sorts ahead of them', () => {
    const bills = mkdtempSync(join(tmpdir(), 'bm-bills-'))
    // A directory whose name passes the name guard. Read blindly, it raises EISDIR and
    // ends the sweep — leaving every image that sorted after it plaintext on disk while
    // the securing step reports nothing wrong.
    mkdirSync(join(bills, '0archive'))
    writeFileSync(join(bills, 'a.png'), plaintextImage('a.png', 'a scan'))
    writeFileSync(join(bills, 'z.png'), plaintextImage('z.png', 'z scan'))
    const key = deriveImageKey(randomBytes(32).toString('hex'))

    expect(encryptExistingImages(bills, key).sealed).toBe(2)

    expect(readBillImage('a.png', bills, key).equals(plaintextImage('a.png', 'a scan'))).toBe(true)
    expect(readBillImage('z.png', bills, key).equals(plaintextImage('z.png', 'z scan'))).toBe(true)
  })

  it('is safe to run twice, and skips files it has already encrypted', () => {
    const bills = mkdtempSync(join(tmpdir(), 'bm-bills-'))
    writeFileSync(join(bills, 'a.png'), plaintextImage('a.png', 'a scan'))
    const key = deriveImageKey(randomBytes(32).toString('hex'))

    encryptExistingImages(bills, key)
    const once = readFileSync(join(bills, 'a.png'))

    expect(encryptExistingImages(bills, key).sealed).toBe(0)
    expect(readFileSync(join(bills, 'a.png')).equals(once)).toBe(true)
  })

  it('leaves an image sealed under another key alone, rather than sealing it again', () => {
    const bills = mkdtempSync(join(tmpdir(), 'bm-bills-'))
    const lost = deriveImageKey(randomBytes(32).toString('hex'))
    const current = deriveImageKey(randomBytes(32).toString('hex'))
    writeFileSync(join(bills, 'a.png'), plaintextImage('a.png', 'the only copy of this scan'))

    // Sealed under a key this machine no longer holds, which is what a restore from another
    // machine leaves behind. Sealing it a second time would replace the only copy of the scan with
    // the ciphertext of a blob, which nothing can ever open again.
    expect(encryptExistingImages(bills, lost).sealed).toBe(1)
    const sealed = readFileSync(join(bills, 'a.png'))

    const swept = encryptExistingImages(bills, current)

    expect(swept.sealed).toBe(0)
    expect(readFileSync(join(bills, 'a.png')).equals(sealed)).toBe(true)
  })

  it('leaves a sealed file alone when its initialisation vector, after the tag, begins like a BMP head', () => {
    const bills = mkdtempSync(join(tmpdir(), 'bm-bills-'))
    const key = deriveImageKey(randomBytes(32).toString('hex'))

    // The layout covered here is the current one, `magic | iv | tag | ciphertext`, with the
    // initialisation vector forced to begin `BM` — the whole of BMP's magic, and the coincidence the
    // old head test could not survive. What this pins is the order of those two fields: the sweep
    // reads the file's first eight bytes, which are the tag, so the vector sits beyond the decision
    // and the coincidence is never consulted. Move the IV in front of the tag and this goes red.
    //
    // The tag is imported from `image-crypto.ts` rather than retyped, so this fixture cannot drift
    // from what `encryptImage` writes — the failure this test had when it held a copy of the literal.
    // The body is still hand-built with `createCipheriv`, because forcing the IV means picking it,
    // and `encryptImage` picks its own. `readBillImage` below is what checks the transcription.
    //
    // A file written before the tag existed, `iv | tag | ciphertext`, is a different shape and this
    // test does not cover it: its IV *is* its head, so the sweep seals it a second time — the
    // accepted loss `bills.ts` documents. No function here writes that shape, so nothing builds a
    // fixture of it; what is pinned here is the shape that carries the tag.
    const iv = Buffer.concat([Buffer.from('BM', 'latin1'), randomBytes(10)])
    const cipher = createCipheriv('aes-256-gcm', key, iv)
    const original = 'a scan that is already sealed'
    const body = Buffer.concat([cipher.update(Buffer.from(original)), cipher.final()])
    const sealed = Buffer.concat([MAGIC, iv, cipher.getAuthTag(), body])
    writeFileSync(join(bills, 'a.bmp'), sealed)

    const swept = encryptExistingImages(bills, key)

    expect(swept).toEqual({ sealed: 0, skipped: 0 })
    expect(readFileSync(join(bills, 'a.bmp')).equals(sealed)).toBe(true)

    // Readable, which is the assertion that matters: a second seal leaves bytes no key opens.
    expect(readBillImage('a.bmp', bills, key).toString()).toBe(original)
  })

  it('leaves a file that is neither a plaintext image nor sealed exactly as it was', () => {
    const bills = mkdtempSync(join(tmpdir(), 'bm-bills-'))
    const key = deriveImageKey(randomBytes(32).toString('hex'))
    // A mislabeled attachment: an image extension over bytes that are not an image. Sealing it
    // would be sealing something this sweep cannot identify, and the file it came from is the
    // office's — leaving it alone is the only answer that cannot lose anything.
    const mistyped = Buffer.from('this is not an image at all, whatever its name says')
    writeFileSync(join(bills, 'notes.png'), mistyped)

    const swept = encryptExistingImages(bills, key)

    expect(swept).toEqual({ sealed: 0, skipped: 0 })
    expect(readFileSync(join(bills, 'notes.png')).equals(mistyped)).toBe(true)
  })

  it('seals a real .bmp, whose head is only two bytes of magic', () => {
    const bills = mkdtempSync(join(tmpdir(), 'bm-bills-'))
    const key = deriveImageKey(randomBytes(32).toString('hex'))
    // The shortest head in `IMAGE_HEADS`, and the one a coincidence could imitate. A file that
    // really is a BMP must still be sealed.
    const bmp = Buffer.concat([Buffer.from('BM', 'latin1'), Buffer.from('six bytes of header'), Buffer.from('pixels')])
    writeFileSync(join(bills, 'scan.bmp'), bmp)

    expect(encryptExistingImages(bills, key).sealed).toBe(1)

    expect(readBillImage('scan.bmp', bills, key).equals(bmp)).toBe(true)
  })

  it('never overwrites a scan sealed under a key this machine does not hold', () => {
    const bills = mkdtempSync(join(tmpdir(), 'bm-bills-'))
    const lost = deriveImageKey(randomBytes(32).toString('hex'))
    const current = deriveImageKey(randomBytes(32).toString('hex'))

    // The exact hole this once fell through. A file sealed under a key this machine no longer
    // holds — what a restore from another machine leaves behind, or what a fresh key beside a
    // surviving bills/ directory leaves behind. The sweep used to seal it a second time, and the
    // key it was sealed under then got "That bill image could not be read."
    //
    // Sealed here with the real `encryptImage`, so this fixture is the same bytes the sweep leaves
    // behind on any machine — the tag included, from the module rather than from a copy of the
    // literal held here, which is what once made this fixture go red for a reason of its own. The
    // coincidence that opened the hole in the older format (an initialisation vector beginning 'BM')
    // is pinned by the test above; what this one pins is the outcome: the file is untouched, and the
    // key that sealed it still opens it.
    writeFileSync(join(bills, 'a.png'), encryptImage(Buffer.from('the only copy of this scan'), lost))
    const before = readFileSync(join(bills, 'a.png'))

    const swept = encryptExistingImages(bills, current)

    expect(swept).toEqual({ sealed: 0, skipped: 0 })
    expect(readFileSync(join(bills, 'a.png')).equals(before)).toBe(true)
    // Still openable under the key it was sealed with, which is the property that was lost.
    expect(readBillImage('a.png', bills, lost).toString()).toBe('the only copy of this scan')
  })

  it('never asks the cipher, whichever key sealed the file', () => {
    // Ruling 22, and the reason it was safe to delete the decrypt: what stops the sweep overwriting
    // a sealed file is where the tag sits, not a question put to the cipher. The tag is eight bytes
    // at the front and the IV comes after it, so a sealed file's head can never match an image
    // magic, and the sweep's answer is the same whether or not the key on this machine opens it —
    // which is what makes the decrypt purely diagnostic, and the reason nothing reads `unopenable`.
    //
    // Asserted by counting the calls, because the two implementations are indistinguishable from
    // the outside otherwise: both leave the file alone and both report the same counts.
    const bills = mkdtempSync(join(tmpdir(), 'bm-bills-'))
    const lost = deriveImageKey(randomBytes(32).toString('hex'))
    const current = deriveImageKey(randomBytes(32).toString('hex'))
    writeFileSync(join(bills, 'a.png'), plaintextImage('a.png', 'a scan'))
    writeFileSync(join(bills, 'b.png'), encryptImage(Buffer.from('sealed elsewhere'), lost))
    vi.mocked(decryptImage).mockClear()

    const swept = encryptExistingImages(bills, current)

    expect(swept).toEqual({ sealed: 1, skipped: 0 })
    expect(vi.mocked(decryptImage)).not.toHaveBeenCalled()
  })

  it('finishes the sweep around files it cannot open, and counts them', () => {
    // A file that cannot be opened at all, sorting ahead of every other image — an antivirus
    // holding it, or an image viewer, on the office's Windows host. The open used to sit outside
    // the per-file `try`, so this raised EACCES out of the whole sweep and every later scan was
    // left in the clear with nothing said about it.
    //
    // A sealed file that cannot be opened is deliberately the same case here. The sweep looks at
    // eight bytes and decides on those alone, so there is no branch a sealed file can fail in that a
    // plaintext one cannot — and the test this one absorbed claimed to exercise the branch that asked
    // the cipher, which its fixture never reached: the head read's `openSync` failed first, and the
    // outer per-file catch is what handled it.
    const bills = mkdtempSync(join(tmpdir(), 'bm-bills-'))
    const key = deriveImageKey(randomBytes(32).toString('hex'))
    const alreadySealed = encryptImage(Buffer.from('already sealed'), key)
    writeFileSync(join(bills, 'a.png'), plaintextImage('a.png', 'a scan'))
    writeFileSync(join(bills, 'b.png'), alreadySealed)
    writeFileSync(join(bills, 'z.png'), plaintextImage('z.png', 'z scan'))

    // Windows ignores the mode bits, and root opens anything, so on those hosts the files are
    // readable and there is no open failure to survive. The assertion that matters below is
    // platform-independent and still runs.
    const unreadable = process.platform !== 'win32' && process.getuid?.() !== 0
    const closed = [join(bills, 'a.png'), join(bills, 'b.png')]
    if (unreadable) for (const path of closed) chmodSync(path, 0o000)

    try {
      const swept = encryptExistingImages(bills, key)

      expect(readBillImage('z.png', bills, key).equals(plaintextImage('z.png', 'z scan'))).toBe(true)

      if (unreadable) {
        // Both left exactly as they were and both counted, which is the whole of what a launch can
        // say about a file it could not open — the count, not the names. Compared by size, the one
        // thing this test can still read: the seal would have added the tag, the IV, the
        // authentication tag and a byte of padding.
        expect(swept).toEqual({ sealed: 1, skipped: 2 })
        expect(statSync(closed[0]!).size).toBe(plaintextImage('a.png', 'a scan').length)
        expect(statSync(closed[1]!).size).toBe(alreadySealed.length)
      }
    } finally {
      if (unreadable) for (const path of closed) chmodSync(path, 0o600)
    }
  })

  it('counts the files it could not seal, so a failed sweep cannot look like nothing to do', () => {
    // The re-review's probe, in the shape it was found in: two plaintext scans, a failure inside the
    // sweep, and both files still plaintext on disk afterwards. The result was `{ sealed: 0 }` — the
    // same value as a bills directory with nothing in it, which is the one thing it must not be.
    // This is why `skipped` exists, and why it is asserted alongside `sealed` rather than instead.
    const bills = mkdtempSync(join(tmpdir(), 'bm-bills-'))
    writeFileSync(join(bills, 'a.png'), plaintextImage('a.png', 'first scan'))
    writeFileSync(join(bills, 'b.jpg'), plaintextImage('b.jpg', 'second scan'))
    // A directory on each temporary's name, so both writes fail. The failure is inside the sweep's
    // per-file `try`, which is exactly the swallow the count is there to make visible.
    mkdirSync(join(bills, 'a.png.sealing'))
    mkdirSync(join(bills, 'b.jpg.sealing'))
    const key = deriveImageKey(randomBytes(32).toString('hex'))

    const swept = encryptExistingImages(bills, key)

    expect(swept).toEqual({ sealed: 0, skipped: 2 })
    expect(readFileSync(join(bills, 'a.png')).toString()).toContain('first scan')
    expect(readFileSync(join(bills, 'b.jpg')).toString()).toContain('second scan')
  })

  it('finishes the sweep around a file it cannot seal', () => {
    const bills = mkdtempSync(join(tmpdir(), 'bm-bills-'))
    writeFileSync(join(bills, 'a.png'), plaintextImage('a.png', 'a scan'))
    // A directory sitting on the name `sealAtomically` writes its temporary under, so the write
    // fails and the cleanup of the temporary fails with it. This is the shape worth pinning: one
    // image that cannot be sealed must not end the sweep with every later image still in the clear,
    // and must not refuse the office their ledger either.
    mkdirSync(join(bills, 'a.png.sealing'))
    writeFileSync(join(bills, 'z.png'), plaintextImage('z.png', 'z scan'))
    const key = deriveImageKey(randomBytes(32).toString('hex'))

    expect(encryptExistingImages(bills, key).sealed).toBe(1)

    expect(readBillImage('z.png', bills, key).equals(plaintextImage('z.png', 'z scan'))).toBe(true)
    // Left exactly as it was, and tried again on the next launch.
    expect(readFileSync(join(bills, 'a.png')).toString()).toContain('a scan')
  })

  it('leaves no sealing temporary behind', () => {
    const bills = mkdtempSync(join(tmpdir(), 'bm-bills-'))
    writeFileSync(join(bills, 'a.png'), plaintextImage('a.png', 'a scan'))
    const key = deriveImageKey(randomBytes(32).toString('hex'))

    expect(encryptExistingImages(bills, key).sealed).toBe(1)

    // The rename is the whole reason the temporary exists; a `.sealing` file left behind would mean
    // the sealed bytes went somewhere other than over the scan.
    expect(readdirSync(bills)).toEqual(['a.png'])
  })

  it('returns 0 for a bills directory that does not exist yet', () => {
    const bills = join(mkdtempSync(join(tmpdir(), 'bm-bills-')), 'nope')
    expect(encryptExistingImages(bills, deriveImageKey('ab'.repeat(32)))).toEqual({
      sealed: 0,
      skipped: 0
    })
  })
})
