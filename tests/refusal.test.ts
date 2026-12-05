import { describe, expect, it, vi } from 'vitest'

// `refusal.ts` branches on `LedgerUnopenableError`, which lives in `db-key.ts`, which talks to the
// operating-system keystore. Nothing here uses it; the mock exists so the module can be loaded at
// all, exactly as in `tests/db-key.test.ts`.
vi.mock('electron', () => ({
  safeStorage: {
    isEncryptionAvailable: () => false,
    encryptString: () => Buffer.alloc(0),
    decryptString: () => {
      throw new Error('cannot decrypt')
    }
  }
}))

import { LedgerKeyError } from '../src/main/core/connection'
import { LedgerUnopenableError } from '../src/main/core/db-key'
import { asRefusal, refusalLine } from '../src/main/core/refusal'

describe('asRefusal', () => {
  it('carries the failure\'s own message when it has no cause', () => {
    // The shape `migrate-encryption.ts` throws: the verification that stands between the office and
    // a rename that replaces their ledger with something they cannot open, and it explains itself in
    // its message. Reading only `cause` reported "The ledger could not be opened on this machine."
    // and dropped it — the one sentence that says what actually went wrong.
    const message = 'The encrypted copy does not match the plaintext ledger: row 3 has price 4500.'
    const refusal = asRefusal(new Error(message))

    expect(refusal.reason).toBe('failed')
    expect(refusal.message).toContain(message)
  })

  it('carries the keystore\'s own message when it has no cause either', () => {
    // `db-key.ts`'s refusal to store a key it cannot protect: no cause, and the text is the whole
    // point — "this machine cannot store the ledger key securely" is not a missing key.
    const refusal = asRefusal(
      new Error('This machine cannot store the ledger key securely, so it has not been saved.')
    )

    expect(refusal.reason).toBe('failed')
    expect(refusal.message).toContain('cannot store the ledger key securely')
  })

  it('prefers the cause over the outer message when there is one', () => {
    // Ruling 17a. `LedgerKeyError`'s own sentence says only that the key did not open the database;
    // the driver's is what names the real failure.
    const wrapped = new Error('The ledger key did not open this database.', {
      cause: new Error('database or disk is full')
    })

    expect(asRefusal(wrapped).message).toContain('database or disk is full')
  })

  it('maps a wrong key to missing, not to unreadable', () => {
    // Ruling 9: the key unwrapped perfectly, so the `unreadable` screen's "a different Windows
    // account" advice would be false.
    const refusal = asRefusal(new LedgerKeyError('The ledger key did not open this database.'))

    expect(refusal.reason).toBe('missing')
  })

  it('keeps the two keystore reasons apart, and quotes each one\'s own text', () => {
    const missing = asRefusal(new LedgerUnopenableError('missing'))
    const unreadable = asRefusal(new LedgerUnopenableError('unreadable'))
    const noKeystore = asRefusal(new LedgerUnopenableError('no-keystore'))

    expect([missing.reason, unreadable.reason, noKeystore.reason]).toEqual([
      'missing',
      'unreadable',
      'no-keystore'
    ])
    expect(missing.message).not.toBe(unreadable.message)
  })

  it('falls back to the plain sentence for a failure that is not an Error at all', () => {
    expect(asRefusal('something threw a string')).toEqual({
      reason: 'failed',
      message: 'The ledger could not be opened on this machine.'
    })
  })
})

describe('refusalLine', () => {
  it('names the refusal, and repeats what it says', () => {
    // A refused launch printed nothing that named the refusal. `asRefusal`'s result went only into
    // `ledgerStatus.refusal`, nothing renders it until Task 8's screens exist, and the only line on
    // stderr was the renderer's "No handler registered for 'items:list'" — a sentence about a
    // missing handler, from a process whose ledger never opened. This is the line a technician gets
    // instead.
    const refusal = asRefusal(new LedgerUnopenableError('missing'))
    const line = refusalLine(refusal)

    expect(line).toContain('missing')
    expect(line).toContain(refusal.message)
  })

  it('names each reason, so four different failures do not print one line', () => {
    expect(refusalLine(asRefusal(new LedgerUnopenableError('missing')))).toContain('missing')
    expect(refusalLine(asRefusal(new LedgerUnopenableError('unreadable')))).toContain('unreadable')
    expect(refusalLine(asRefusal(new LedgerUnopenableError('no-keystore')))).toContain('no-keystore')
    const wrongKey = asRefusal(new LedgerKeyError('The ledger key did not open this database.'))
    expect(refusalLine(wrongKey)).toContain('missing')
    expect(refusalLine(asRefusal(new Error('database or disk is full')))).toContain('failed')
  })
})
