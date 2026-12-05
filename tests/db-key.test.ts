import { randomBytes } from 'node:crypto'
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const available = { value: true }
// Keyed by the blob's bytes, not by the Buffer object. The store writes the blob to a
// file and reads back a *different* Buffer holding the same bytes, so an identity-keyed
// Map would fail every round trip and report a written key as unreadable.
const table = new Map<string, string>()

vi.mock('electron', () => ({
  safeStorage: {
    isEncryptionAvailable: () => available.value,
    encryptString: (value: string) => {
      // Opaque and non-deterministic, as the real keystore is: the plaintext must not be
      // recoverable from the blob, which is what the on-disk test checks.
      const wrapped = randomBytes(32)
      table.set(wrapped.toString('hex'), value)
      return wrapped
    },
    decryptString: (blob: Buffer) => {
      const value = table.get(blob.toString('hex'))
      if (value === undefined) throw new Error('cannot decrypt')
      return value
    }
  }
}))

const { createDbKeyStore, assertKeystoreUsable, isKeyHex, LedgerUnopenableError } = await import(
  '../src/main/core/db-key'
)

function tempStore(): string {
  return join(mkdtempSync(join(tmpdir(), 'bm-key-')), 'db-key.bin')
}

beforeEach(() => {
  available.value = true
  table.clear()
})

describe('createDbKeyStore', () => {
  it('reports absent before anything is stored', () => {
    expect(createDbKeyStore(tempStore()).state()).toBe('absent')
  })

  it('creates a key, reports present, and reads back the same 64 hex characters', () => {
    const store = createDbKeyStore(tempStore())
    const created = store.create()

    expect(isKeyHex(created)).toBe(true)
    expect(store.state()).toBe('present')
    expect(store.read()).toBe(created)
  })

  it('never writes the key to disk unwrapped', () => {
    const path = tempStore()
    const created = createDbKeyStore(path).create()

    const onDisk = readFileSync(path)
    expect(onDisk.includes(Buffer.from(created, 'utf8'))).toBe(false)
    expect(onDisk.includes(Buffer.from(created, 'hex'))).toBe(false)
  })

  it('leaves the keystore and nothing else behind', () => {
    const path = tempStore()
    createDbKeyStore(path).create()

    // Catches a write that reaches the directory without being renamed into place, which
    // is the half of the atomic write a test can honestly observe from here.
    expect(readdirSync(dirname(path))).toEqual(['db-key.bin'])
  })

  it('reports unreadable, not absent, when a stored key will not unwrap', () => {
    const path = tempStore()
    createDbKeyStore(path).create()
    writeFileSync(path, Buffer.from('not something this keystore wrote'))

    const store = createDbKeyStore(path)
    expect(store.state()).toBe('unreadable')
    expect(() => store.read()).toThrow()
  })

  it('reports unreadable when the file holds something that is not a key', async () => {
    const path = tempStore()
    // A blob this keystore did write, unwrapping to something that is not a key — which
    // is the file state `state()` has to call unreadable rather than absent.
    const { safeStorage } = await import('electron')
    writeFileSync(path, safeStorage.encryptString('deadbeef'))

    expect(createDbKeyStore(path).state()).toBe('unreadable')
  })

  it('refuses to adopt something that is not a key, leaving the store alone', () => {
    const store = createDbKeyStore(tempStore())

    expect(() => store.adopt('deadbeef')).toThrow(/not a ledger key/i)
    expect(store.state()).toBe('absent')
  })

  it('adopt stores a key supplied from elsewhere and reads it back', () => {
    const store = createDbKeyStore(tempStore())
    const hex = 'a'.repeat(64)
    store.adopt(hex)

    expect(store.state()).toBe('present')
    expect(store.read()).toBe(hex)
  })
})

describe('assertKeystoreUsable', () => {
  it('throws when the keystore is unavailable and the hatch is shut', () => {
    available.value = false
    expect(() => assertKeystoreUsable(false)).toThrow(/securely/i)
  })

  it('passes when the keystore is unavailable but the hatch is open', () => {
    available.value = false
    expect(() => assertKeystoreUsable(true)).not.toThrow()
  })
})

describe('LedgerUnopenableError', () => {
  it('keeps the two reasons apart and words them differently', () => {
    const missing = new LedgerUnopenableError('missing')
    const unreadable = new LedgerUnopenableError('unreadable')

    expect(missing.reason).toBe('missing')
    expect(unreadable.reason).toBe('unreadable')
    // Collapsing these to one message is how §4.1's mistake gets made in the UI.
    expect(missing.message).not.toBe(unreadable.message)
  })
})
