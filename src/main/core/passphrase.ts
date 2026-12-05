import { safeStorage } from 'electron'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

/**
 * The backup passphrase, wrapped by the operating system keystore.
 *
 * It is stored rather than asked for every night so the backup can run unattended.
 * It is deliberately NOT machine-bound inside the backup itself — the machine that
 * has to restore is the cold spare, which has a different keystore — so this file
 * is a convenience for the host, not the key to the archive.
 *
 * If the office loses the passphrase, every backup becomes permanently unreadable.
 * There is no recovery path, by design.
 */

export interface PassphraseStore {
  set(value: string): void
  get(): string | null
  clear(): void
}

export function createPassphraseStore(storePath: string): PassphraseStore {
  return {
    set(value: string): void {
      if (!safeStorage.isEncryptionAvailable()) {
        throw new Error(
          'This machine cannot store the backup passphrase securely, so it has not been saved.'
        )
      }
      mkdirSync(dirname(storePath), { recursive: true })
      writeFileSync(storePath, safeStorage.encryptString(value))
    },

    get(): string | null {
      if (!existsSync(storePath)) return null
      try {
        return safeStorage.decryptString(readFileSync(storePath))
      } catch {
        // A read or decrypt failure — a keystore that has changed under us (a different
        // Windows account), a store this account cannot open, a truncated file — comes
        // back as `null`, exactly as a machine that has never set one does. The two cases
        // cannot be told apart from here, and refusing to start over it would trade a
        // recoverable annoyance for an app that will not open, so the ambiguity is
        // deliberate and it is this module's answer to stay.
        //
        // What it costs: `hasPassphrase: false` re-offers the setup form to an admin
        // whose passphrase is set and working. The card's copy is what stands in the way
        // of the consequence — a second passphrase, typed into that form, is used for
        // every backup from then on while the backups already in the folder stay readable
        // only with the first. That is why the copy says the app will not offer to change
        // a passphrase later. See Task 8.
        return null
      }
    },

    clear(): void {
      rmSync(storePath, { force: true })
    }
  }
}
