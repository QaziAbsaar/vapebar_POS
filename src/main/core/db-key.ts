import { safeStorage } from 'electron'
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'

/**
 * The database key, wrapped by the operating system keystore.
 *
 * This is NOT the backup passphrase and must not be confused with it. The passphrase
 * protects the archive and is a thing a human remembers; this key protects the live
 * ledger and is a thing only this machine has, so a copied items.db is inert.
 */

export type KeyState = 'absent' | 'present' | 'unreadable'

export interface DbKeyStore {
  state(): KeyState
  /** The key as 64 lowercase hex characters. Throws unless `state()` is `'present'`. */
  read(): string
  /** Generates, wraps and stores a fresh key, returning it as hex. */
  create(): string
  /** Stores a key supplied from somewhere else — a restored backup — wrapped for this machine. */
  adopt(hex: string): void
}

/** True when `value` is 64 lowercase hex characters, i.e. 32 bytes. */
export function isKeyHex(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{64}$/.test(value)
}

/**
 * The ledger cannot be opened on this machine.
 *
 * The reasons read the same to a program and mean different things to the office, so they are
 * kept apart here rather than collapsed. `missing` is a machine that never had the key,
 * `unreadable` is one that has it and cannot unwrap it, which on Windows means a different
 * account, and `no-keystore` is a machine whose operating-system keystore cannot protect a key at
 * all — the one case with nothing behind it, because nothing has been encrypted there yet. The
 * refusal screen words them differently.
 */
export class LedgerUnopenableError extends Error {
  constructor(readonly reason: 'no-keystore' | 'missing' | 'unreadable') {
    super(
      reason === 'missing'
        ? 'This ledger is encrypted and no key for it was found on this machine.'
        : reason === 'unreadable'
          ? 'The key for this ledger is on this machine but cannot be read by this account.'
          : 'This machine cannot store the ledger key securely, so the ledger cannot be ' +
            'encrypted on it. Nothing has been encrypted here yet, and nothing is lost.'
    )
    this.name = 'LedgerUnopenableError'
  }
}

/**
 * Refuses to continue on a machine whose keystore cannot actually protect anything.
 *
 * `safeStorage.isEncryptionAvailable()` returning false is not a harmless degradation:
 * Electron then falls back to a hardcoded key and writes something that looks encrypted
 * and is not. Proceeding would produce a ledger encrypted in appearance only, which is
 * worse than a plainly unencrypted one because the interface would claim otherwise.
 *
 * `allowInsecure` opens a hatch for the Linux smoke harness, where no keyring exists.
 * It is gated on `app.isPackaged === false` at the call site, so the shipped installer
 * cannot reach it.
 */
export function assertKeystoreUsable(allowInsecure: boolean): void {
  if (safeStorage.isEncryptionAvailable()) return
  if (allowInsecure) return
  throw new LedgerUnopenableError('no-keystore')
}

export function createDbKeyStore(storePath: string): DbKeyStore {
  const generate = (): string => randomBytes(32).toString('hex')

  const unwrap = (): string => {
    const value = safeStorage.decryptString(readFileSync(storePath))
    if (!isKeyHex(value)) {
      throw new Error('The stored ledger key is not a key.')
    }
    return value
  }

  const wrap = (hex: string): void => {
    if (!safeStorage.isEncryptionAvailable()) {
      throw new Error('This machine cannot store the ledger key securely, so it has not been saved.')
    }
    const dir = dirname(storePath)
    mkdirSync(dir, { recursive: true })

    // Write beside the target, then rename over it. A torn write straight to storePath
    // would leave a file that will not unwrap, and `state()` would call a valid key
    // `unreadable` — the state whose screen tells the office the key belongs to a
    // different Windows account. That is the one way this module can manufacture a
    // refusal out of a good key, and both write paths are exposed to it: a first
    // `create()`, and an `adopt()` during a restore. Each sits immediately before the
    // ledger is opened, so neither can be the write that loses the key.
    const temp = join(dir, `${basename(storePath)}.tmp`)
    writeFileSync(temp, safeStorage.encryptString(hex))

    // The temporary is in the same directory as the target on purpose: a rename across
    // filesystems is a copy, and a copy is not atomic. The name is fixed rather than
    // random so a partial write left by a failure is reused by the next attempt instead
    // of accumulating — it holds only wrapped bytes, so there is nothing in it to leak.
    renameSync(temp, storePath)
  }

  return {
    state(): KeyState {
      if (!existsSync(storePath)) return 'absent'
      try {
        unwrap()
        return 'present'
      } catch {
        // Deliberately NOT collapsed into 'absent' the way `passphrase.ts` collapses
        // its own two cases. There the ambiguity costs an admin a re-typed passphrase.
        // Here it would mean generating a fresh key beside a database sealed with the
        // old one, which reads as "the ledger is gone" and is not recoverable by
        // retrying. See the spec's §4.1.
        return 'unreadable'
      }
    },

    read(): string {
      if (!existsSync(storePath)) {
        throw new Error('No ledger key has been stored on this machine.')
      }
      return unwrap()
    },

    create(): string {
      const hex = generate()
      wrap(hex)
      return hex
    },

    adopt(hex: string): void {
      if (!isKeyHex(hex)) throw new Error('That is not a ledger key.')
      wrap(hex)
    }
  }
}
