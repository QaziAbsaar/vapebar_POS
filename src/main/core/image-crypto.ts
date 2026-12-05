import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto'

/**
 * Sealing and opening bill images.
 *
 * The database key is not used directly. HKDF derives a separate key for images so that
 * the two uses never share a key stream, and so the image format can be changed later
 * without touching the database.
 *
 * Layout is `magic | iv | tag | ciphertext`. The tag is stored, not appended after the
 * ciphertext, because a length check on read is cheaper when both fixed-size fields are
 * at the front.
 *
 * The magic is what makes a sealed file self-identifying, and it is load-bearing rather than
 * cosmetic. Without it the only way to tell a sealed file from a plaintext scan is its leading
 * bytes — which for a sealed file are twelve random ones, so roughly one file in sixteen
 * thousand begins `ff d8 ff` and one in sixty-five thousand begins `BM`, the whole of BMP's
 * magic. A guess that goes the wrong way costs the office the only copy of a scan: it is sealed
 * a second time, and nothing can open the result. With a tag in the file the answer is exact —
 * the sweep reads it and never has to ask a key anything.
 */

/**
 * Fixed tag every sealed image begins with. Eight bytes, and nothing that can be mistaken for an
 * image head.
 *
 * Exported so the test that pins that second claim can compare this buffer against the real
 * `IMAGE_HEADS` list rather than holding a copy of either, which is the pair that has to agree.
 */
export const MAGIC = Buffer.from('BILLIMG\x01', 'latin1')

const IV_BYTES = 12
const TAG_BYTES = 16
const CIPHER = 'aes-256-gcm'
/** Changing this string makes every existing image unreadable. It is versioned for that reason. */
const HKDF_INFO = 'bill-image-v1'

/** Derives the 32-byte image key from the database key. Stable across runs, by design. */
export function deriveImageKey(dbKeyHex: string): Buffer {
  return Buffer.from(
    hkdfSync('sha256', Buffer.from(dbKeyHex, 'hex'), Buffer.alloc(0), HKDF_INFO, 32)
  )
}

/**
 * True when `blob` starts with the sealed-image tag, i.e. it is a sealed file and not a plaintext one.
 *
 * Not exported, because `decryptImage` below is its only caller and the only thing that needs the
 * answer: it is how the one function that can open this format recognises it. Reading the head is
 * enough, because the tag sits at the front — a file that carries it was written by `encryptImage`.
 * The sweep does not use this and must not: it decides on the tag's *position*, which is a different
 * question asked without a buffer, and asking this one there would mean reading the whole file.
 */
function isSealedImage(blob: Buffer): boolean {
  return blob.length >= MAGIC.length && blob.subarray(0, MAGIC.length).equals(MAGIC)
}

export function encryptImage(plain: Buffer, key: Buffer): Buffer {
  const iv = randomBytes(IV_BYTES)
  const cipher = createCipheriv(CIPHER, key, iv)
  const ciphertext = Buffer.concat([cipher.update(plain), cipher.final()])
  return Buffer.concat([MAGIC, iv, cipher.getAuthTag(), ciphertext])
}

export function decryptImage(blob: Buffer, key: Buffer): Buffer {
  if (blob.length < MAGIC.length + IV_BYTES + TAG_BYTES || !isSealedImage(blob)) {
    throw new Error('That bill image is not readable.')
  }

  const iv = blob.subarray(MAGIC.length, MAGIC.length + IV_BYTES)
  const tag = blob.subarray(MAGIC.length + IV_BYTES, MAGIC.length + IV_BYTES + TAG_BYTES)
  const ciphertext = blob.subarray(MAGIC.length + IV_BYTES + TAG_BYTES)

  try {
    const decipher = createDecipheriv(CIPHER, key, iv)
    decipher.setAuthTag(tag)
    return Buffer.concat([decipher.update(ciphertext), decipher.final()])
  } catch {
    // A wrong key, a corrupted file, or a file that was never encrypted. The caller
    // cannot act on the difference, and GCM has already told us the bytes are not
    // authentic, so no partial output is returned.
    throw new Error('That bill image could not be read. It may have been damaged.')
  }
}
