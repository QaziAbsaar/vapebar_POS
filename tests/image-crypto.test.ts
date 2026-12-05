import { describe, expect, it } from 'vitest'
import { randomBytes } from 'node:crypto'
import { IMAGE_HEADS } from '../src/main/core/images'
import { decryptImage, deriveImageKey, encryptImage, MAGIC } from '../src/main/core/image-crypto'

const key = () => deriveImageKey(randomBytes(32).toString('hex'))

describe('image encryption', () => {
  it('round-trips bytes exactly', () => {
    // One key for both halves: `key()` derives a fresh random database key per call, so
    // calling it twice here would seal under one key and open under another.
    const k = key()
    const plain = Buffer.from('a photograph of a supplier invoice')
    const sealed = encryptImage(plain, k)
    expect(decryptImage(sealed, k).equals(plain)).toBe(true)
  })

  it('round-trips an empty buffer', () => {
    const k = key()
    expect(decryptImage(encryptImage(Buffer.alloc(0), k), k).length).toBe(0)
  })

  it('does not contain the plaintext bytes', () => {
    const plain = Buffer.from('INVOICE-4471-SUPPLIER-NAME')
    const sealed = encryptImage(plain, key())
    expect(sealed.includes(plain)).toBe(false)
  })

  it('produces different ciphertext for the same input every time', () => {
    const k = key()
    const plain = Buffer.from('same bytes')
    expect(encryptImage(plain, k).equals(encryptImage(plain, k))).toBe(false)
  })

  it('refuses to decrypt under a different key', () => {
    const sealed = encryptImage(Buffer.from('secret'), key())
    expect(() => decryptImage(sealed, key())).toThrow()
  })

  it('refuses a truncated blob rather than returning short bytes', () => {
    // Asserting the message, not merely that something threw. Without the length check
    // this still throws — `createDecipheriv` rejects a 10-byte IV — so a bare `toThrow()`
    // was green with the guard deleted, measuring nothing it names.
    const sealed = encryptImage(Buffer.from('secret'), key())
    expect(() => decryptImage(sealed.subarray(0, 10), key())).toThrow(
      'That bill image is not readable.'
    )
  })

  it('detects a flipped bit instead of returning corrupted bytes', () => {
    const k = key()
    const sealed = encryptImage(Buffer.from('secret bytes here'), k)
    sealed[sealed.length - 1] ^= 0x01
    expect(() => decryptImage(sealed, k)).toThrow()
  })

  it('refuses a blob whose seal tag is damaged, rather than opening it anyway', () => {
    // The tag is at the front, outside everything AES-GCM authenticates — the IV, the
    // authentication tag and the ciphertext are all untouched below it, so a build without the tag
    // check decrypts this happily and hands back the plaintext of a file whose own header says it
    // is not one of ours. Asserting the message, not merely that something threw.
    const k = key()
    const damaged = Buffer.from(encryptImage(Buffer.from('a scan'), k))
    damaged[0] ^= 0x01

    expect(() => decryptImage(damaged, k)).toThrow('That bill image is not readable.')
  })

  it('puts the seal tag where no accepted image head can match it', () => {
    // The one fact the whole sweep's safety rests on: `encryptExistingImages` leaves a file alone
    // when its leading bytes match none of `IMAGE_HEADS`, and a sealed file's leading bytes are this
    // tag. Both halves are taken from the real code — the tag from a real `encryptImage` call, the
    // heads from the list the sweep itself tests against — because the two safety fixtures in
    // `bills.test.ts` hand-build their sealed bytes: they are red or green for the bytes they wrote,
    // not for what the sweep would do with a file `encryptImage` actually produced. Change the tag
    // and they still hand-build it, so they cannot be what pins this.
    const sealed = encryptImage(Buffer.from('a scan'), key())
    // Exactly what the sweep reads before deciding: as many bytes as its longest head, PNG's eight.
    const head = sealed.subarray(0, Math.max(...IMAGE_HEADS.map((magic) => magic.length)))

    expect(head.subarray(0, MAGIC.length).equals(MAGIC)).toBe(true)

    // Compared the way the sweep compares, prefix-wise: a head that is a prefix of the tag matches
    // the file and seals it a second time, so that is the case this rules out. Against the exported
    // list rather than a copy of it, so a head added later is covered the day it is added.
    expect(IMAGE_HEADS.length).toBeGreaterThan(0)
    for (const magic of IMAGE_HEADS) {
      expect(head.subarray(0, magic.length).equals(magic)).toBe(false)
    }
  })

  it('derives a 32-byte key, and different database keys give different image keys', () => {
    const a = randomBytes(32).toString('hex')
    const b = randomBytes(32).toString('hex')
    expect(deriveImageKey(a).length).toBe(32)
    expect(deriveImageKey(a).equals(deriveImageKey(b))).toBe(false)
  })

  it('derives the same image key from the same database key, every run', () => {
    // If this were not stable, every image encrypted before a restart would be lost.
    const a = 'ab'.repeat(32)
    expect(deriveImageKey(a).equals(deriveImageKey(a))).toBe(true)
  })

  it('derives a fixed image key for a fixed database key', () => {
    // A known-answer vector, and the only test here that pins the derivation's identity
    // rather than its self-consistency. Every other assertion above holds whatever
    // HKDF_INFO, the salt, the hash and the output length are, because HKDF is
    // deterministic within a run — so changing any of them orphaned every image in the
    // office and left this suite green. The value below was produced by this
    // implementation and is frozen from here: if it moves, something just made every
    // existing bill image unreadable, and that must not be a silent change.
    expect(deriveImageKey('ab'.repeat(32)).toString('hex')).toBe(
      '6ffce8f166f85a0c0612d8a050f533392dd615d8dde2bf743345230e1c872b07'
    )
  })
})
