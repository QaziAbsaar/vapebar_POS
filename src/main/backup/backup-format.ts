import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto'
import { open, readFile } from 'node:fs/promises'

/**
 * The encrypted backup container.
 *
 * Layout: a clear-text header (magic, version, scrypt salt), then a sequence of
 * members. Each member is `ciphertextLength | iv | tag | ciphertext`, where the
 * plaintext is `nameLength | name | data` — the name travels inside the
 * ciphertext, so the file reveals neither filenames nor the number of bills
 * beyond the member count, which nothing reads. A member whose length field is
 * END_MARKER ends the sequence.
 *
 * Per-member AEAD rather than one tag over the whole stream: it streams without
 * buffering the backup in memory, and each member's authentication tag detects
 * corruption or tampering on its own, so no separate hash list is needed.
 *
 * The header is not authenticated. Tampering with the version or salt fails
 * decryption on the first member, and appending data leaves trailing bytes,
 * which `readContainer` rejects. Corrupting a length field shows up as a
 * truncated file — the two are genuinely indistinguishable at that point, and
 * both are honest failures.
 *
 * This module deliberately imports nothing from `electron`.
 */

const MAGIC = Buffer.from('BMBACKUP', 'utf8')

/**
 * The container format written today.
 *
 * Version 2 carries the ledger key as a member, so the machine that restores a backup can open
 * what it restores. Version 1 does not, and still reads — every backup the office already holds
 * was written by it.
 */
export const VERSION = 2

/**
 * The member holding the raw 32 bytes of the ledger key.
 *
 * Named here rather than in `backup.ts`, whose `planMembers` writes it, for the same reason
 * `DATABASE_MEMBER` is named once there: the writer and `restoreBackup`'s reader have to agree,
 * and a mismatch would be discovered by a cold spare on the day the host died.
 */
export const KEY_MEMBER = 'db-key.bin'

const SALT_BYTES = 32
const IV_BYTES = 12
const TAG_BYTES = 16
const KEY_BYTES = 32
const LENGTH_BYTES = 4
const NAME_LENGTH_BYTES = 2
const MAX_NAME_BYTES = 0xfffe

/** One message for every way a container can be cut short, raised from two places. */
const INCOMPLETE = 'That backup file is incomplete.'

/** A length no real member can have, so it can only be the end of the sequence. */
const END_MARKER = 0xffffffff

/**
 * scrypt work factor: 128 MiB and roughly a third of a second per derivation.
 *
 * OWASP's floor for scrypt is N=2^17 and this is the one moment being there costs nothing. The
 * work factor is a compile-time constant rather than a field in the container, so raising it
 * later would leave every backup already in the folder unreadable — failing as a wrong
 * passphrase, for a passphrase that is right. `maxmem` has to clear 128 * N * r.
 */
const SCRYPT = { N: 1 << 17, r: 8, p: 1, maxmem: 256 * 1024 * 1024 }

const HEADER_BYTES = MAGIC.length + 1 + SALT_BYTES

export interface BackupMember {
  name: string
  data: Buffer
}

function deriveKey(passphrase: string, salt: Buffer): Buffer {
  return scryptSync(passphrase, salt, KEY_BYTES, SCRYPT)
}

function buildHeader(salt: Buffer): Buffer {
  const header = Buffer.alloc(HEADER_BYTES)
  MAGIC.copy(header, 0)
  header.writeUInt8(VERSION, MAGIC.length)
  salt.copy(header, MAGIC.length + 1)
  return header
}

/**
 * Writes `members` to `destPath` as an encrypted container.
 *
 * Members are consumed one at a time, so peak memory is the largest single member
 * rather than the whole backup.
 */
export async function writeContainer(
  destPath: string,
  members: AsyncIterable<BackupMember>,
  passphrase: string
): Promise<void> {
  const salt = randomBytes(SALT_BYTES)
  const key = deriveKey(passphrase, salt)
  const handle = await open(destPath, 'w')

  try {
    await handle.write(buildHeader(salt))

    for await (const member of members) {
      const name = Buffer.from(member.name, 'utf8')
      if (name.length === 0 || name.length > MAX_NAME_BYTES) {
        throw new Error(`A backup entry has an unusable name: ${member.name}`)
      }

      const nameLength = Buffer.alloc(NAME_LENGTH_BYTES)
      nameLength.writeUInt16BE(name.length, 0)
      const plaintext = Buffer.concat([nameLength, name, member.data])

      const iv = randomBytes(IV_BYTES)
      const cipher = createCipheriv('aes-256-gcm', key, iv)
      const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()])

      const header = Buffer.alloc(LENGTH_BYTES + IV_BYTES + TAG_BYTES)
      header.writeUInt32BE(ciphertext.length, 0)
      iv.copy(header, LENGTH_BYTES)
      cipher.getAuthTag().copy(header, LENGTH_BYTES + IV_BYTES)

      await handle.write(header)
      await handle.write(ciphertext)
    }

    const end = Buffer.alloc(LENGTH_BYTES)
    end.writeUInt32BE(END_MARKER, 0)
    await handle.write(end)

    // The read-back in `performBackup` reads through the page cache, so it cannot tell data the OS
    // has flushed from data it has not — it proves the container is logically complete, not that it
    // would survive the power cut this office gets. Without this sync a cut between here and the
    // rename leaves a real `.vbbackup` name holding a directory entry whose data never landed, and
    // `readStatus` trusts that name for another twenty hours.
    await handle.sync()
  } finally {
    await handle.close()
  }
}

/**
 * Reads a container back into memory.
 *
 * Buffers the whole file, unlike writing. Reading is the rare, deliberate path —
 * a verification straight after a write, or a restore — and a desktop machine
 * holds a backup of this size comfortably. ponytail: whole-file read, stream it
 * if backups ever outgrow memory.
 */
export async function readContainer(
  sourcePath: string,
  passphrase: string
): Promise<BackupMember[]> {
  const raw = await readFile(sourcePath)

  if (raw.length < HEADER_BYTES || !raw.subarray(0, MAGIC.length).equals(MAGIC)) {
    throw new Error('That file is not a Vapebar backup.')
  }

  const version = raw.readUInt8(MAGIC.length)

  // Deliberately not `version !== VERSION`. Every backup the office already holds was written by
  // version 1, so refusing anything but the current version would make all of them unrestorable,
  // with a message blaming the version — a backup that cannot be read is the one failure this
  // whole feature exists to prevent. An older container is accepted because it is simply a
  // container with no key member, and restores exactly as it always did. A newer one is refused,
  // and the message says which direction: "a different version" reads as "this file is wrong",
  // which sends the office hunting for another backup when the fix is updating this copy.
  if (version > VERSION) {
    throw new Error(
      `That backup was written by a newer version of the app (format ${version}). ` +
        `Update this copy of Vapebar and try again.`
    )
  }

  const salt = raw.subarray(MAGIC.length + 1, HEADER_BYTES)
  const key = deriveKey(passphrase, salt)

  const members: BackupMember[] = []
  let offset = HEADER_BYTES

  for (;;) {
    if (offset + LENGTH_BYTES > raw.length) {
      throw new Error(INCOMPLETE)
    }
    const length = raw.readUInt32BE(offset)
    offset += LENGTH_BYTES
    if (length === END_MARKER) break

    if (offset + IV_BYTES + TAG_BYTES + length > raw.length) {
      throw new Error(INCOMPLETE)
    }

    const iv = raw.subarray(offset, offset + IV_BYTES)
    offset += IV_BYTES
    const tag = raw.subarray(offset, offset + TAG_BYTES)
    offset += TAG_BYTES

    const decipher = createDecipheriv('aes-256-gcm', key, iv)
    decipher.setAuthTag(tag)

    let plaintext: Buffer
    try {
      plaintext = Buffer.concat([
        decipher.update(raw.subarray(offset, offset + length)),
        decipher.final()
      ])
    } catch (cause) {
      // Only the decryption is wrapped, and only its failures are relabelled. A
      // failed authentication tag is what a wrong passphrase and a damaged file
      // both look like, and they are genuinely indistinguishable here. Catching
      // the whole parse loop instead would mean deciding what to rethrow by
      // matching on error text, and a later edit inside that loop would silently
      // collapse into "wrong passphrase" — which sends a user hunting for a
      // mistyped passphrase when the real problem is a damaged file.
      throw new Error('The passphrase is wrong, or the backup file is damaged.', { cause })
    }
    offset += length

    const nameLength = plaintext.readUInt16BE(0)
    const name = plaintext.subarray(NAME_LENGTH_BYTES, NAME_LENGTH_BYTES + nameLength).toString('utf8')
    const data = plaintext.subarray(NAME_LENGTH_BYTES + nameLength)

    members.push({ name, data })
  }

  if (offset !== raw.length) {
    throw new Error('That backup file has unexpected trailing data.')
  }

  return members
}
