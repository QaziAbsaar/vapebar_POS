import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { readContainer, writeContainer, type BackupMember } from '../src/main/backup/backup-format'

function target(): string {
  return join(mkdtempSync(join(tmpdir(), 'bm-container-')), 'x.vbbackup')
}

async function* stream(members: BackupMember[]): AsyncIterable<BackupMember> {
  for (const member of members) yield member
}

/**
 * The version byte, straight after the magic in the clear-text header.
 *
 * Every container below that claims a version other than this app's is a real one written
 * by `writeContainer` with this single byte patched. That is not a shortcut around building
 * one: the header layout is fixed, the version is the only field a different app version
 * changes, and a version 1 container written by the app before this change differs from one
 * written by this app with no key member in nothing else at all.
 */
const VERSION_OFFSET = 'BMBACKUP'.length

const SAMPLE: BackupMember[] = [
  { name: 'manifest.json', data: Buffer.from('{"images":[]}', 'utf8') },
  { name: 'items.db', data: Buffer.from('pretend this is a database', 'utf8') },
  { name: 'bills/one.jpg', data: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00]) }
]

async function containerStamped(version: number): Promise<string> {
  const path = target()
  await writeContainer(path, stream(SAMPLE), 'pw')
  const raw = readFileSync(path)
  raw.writeUInt8(version, VERSION_OFFSET)
  writeFileSync(path, raw)
  return path
}

describe('backup container', () => {
  it('round-trips every member byte for byte', async () => {
    const path = target()
    await writeContainer(path, stream(SAMPLE), 'correct horse battery staple')

    const read = await readContainer(path, 'correct horse battery staple')

    expect(read.map((m) => m.name)).toEqual(['manifest.json', 'items.db', 'bills/one.jpg'])
    expect(read[1]!.data.equals(SAMPLE[1]!.data)).toBe(true)
    expect(read[2]!.data.equals(SAMPLE[2]!.data)).toBe(true)
  })

  it('writes no plaintext of any member into the file', async () => {
    const path = target()
    await writeContainer(path, stream(SAMPLE), 'correct horse battery staple')

    const raw = readFileSync(path).toString('latin1')
    expect(raw).not.toContain('pretend this is a database')
    expect(raw).not.toContain('manifest.json')
  })

  it('rejects the wrong passphrase', async () => {
    const path = target()
    await writeContainer(path, stream(SAMPLE), 'right')

    await expect(readContainer(path, 'wrong')).rejects.toThrow(
      'The passphrase is wrong, or the backup file is damaged.'
    )
  })

  it('detects a single flipped byte in the ciphertext', async () => {
    const path = target()
    await writeContainer(path, stream(SAMPLE), 'pw')

    // Well inside the first member's ciphertext: past the 41-byte header and the
    // 32-byte member header. Flipping a byte in the trailing end marker instead
    // would corrupt a length, which is reported as a truncated file.
    const raw = readFileSync(path)
    raw[41 + 32 + 4] ^= 0x01
    writeFileSync(path, raw)

    await expect(readContainer(path, 'pw')).rejects.toThrow(
      'The passphrase is wrong, or the backup file is damaged.'
    )
  })

  it('rejects a file that is not one of ours', async () => {
    const path = target()
    writeFileSync(path, 'just a text file')

    await expect(readContainer(path, 'pw')).rejects.toThrow(
      'That file is not a Vapebar backup.'
    )
  })

  it('rejects a truncated file rather than returning partial members', async () => {
    const path = target()
    await writeContainer(path, stream(SAMPLE), 'pw')

    const raw = readFileSync(path)
    writeFileSync(path, raw.subarray(0, raw.length - 5))

    // The message matters, not just the rejection: a truncated container must never
    // report itself as a wrong passphrase, which would send a user hunting for a
    // mistyped passphrase while their backup is actually cut short.
    await expect(readContainer(path, 'pw')).rejects.toThrow('That backup file is incomplete.')
  })

  it('rejects trailing data appended to a valid container', async () => {
    const path = target()
    await writeContainer(path, stream(SAMPLE), 'pw')

    writeFileSync(path, Buffer.concat([readFileSync(path), Buffer.from('extra')]))

    await expect(readContainer(path, 'pw')).rejects.toThrow('unexpected trailing data')
  })

  it('handles an empty member list', async () => {
    const path = target()
    await writeContainer(path, stream([]), 'pw')

    expect(await readContainer(path, 'pw')).toEqual([])
  })

  it('stamps a container with the version this app writes', async () => {
    const path = target()
    await writeContainer(path, stream(SAMPLE), 'pw')

    // The number is the format's public identity, and it is pinned here rather than read
    // from the module: version 2 is what says "this container may carry a key member", and a
    // build that quietly stamped 1 would be claiming a shape it does not have.
    expect(readFileSync(path).readUInt8(VERSION_OFFSET)).toBe(2)
  })

  it('still reads a version 1 container, so every backup the office already holds restores', async () => {
    const path = await containerStamped(1)

    const read = await readContainer(path, 'pw')

    expect(read.map((m) => m.name)).toEqual(['manifest.json', 'items.db', 'bills/one.jpg'])
    expect(read[1]!.data.equals(SAMPLE[1]!.data)).toBe(true)
  })

  it('refuses a container from a newer version, and says which direction', async () => {
    const path = await containerStamped(3)

    // The exact wording, because the direction is the whole message: "a different version of
    // the app" reads as "this file is wrong" and sends the office hunting for another backup,
    // when the real fix is updating the copy of the app in front of them.
    await expect(readContainer(path, 'pw')).rejects.toThrow(
      'That backup was written by a newer version of the app (format 3). ' +
        'Update this copy of Vapebar and try again.'
    )
  })
})
