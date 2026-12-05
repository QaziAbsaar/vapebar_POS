import type { LedgerRefusal } from '../../shared/types'
import { LedgerUnopenableError } from './db-key'
import { LedgerKeyError } from './connection'

/**
 * Turns whatever went wrong during startup into something a refusal screen can read.
 *
 * Its own module because it is a decision, not a line of wiring: what the office is told about a
 * ledger that will not open is the whole of what they can act on, and inside `index.ts` this was
 * unreachable by any test — `index.ts` cannot be imported without an Electron app behind it.
 *
 * The two error types are branched on rather than their sentences, which is what keeps this working
 * when a message is reworded: `LedgerUnopenableError` already names its own reason, and
 * `LedgerKeyError` is the key that is here simply not being the key for this ledger.
 *
 * That second one is `missing` on purpose, and it is the one interesting call here. The key
 * unwrapped perfectly — so `unreadable` is wrong, and its screen would tell the office their key
 * belongs to a different Windows account, advice that is false for a key that is the wrong key.
 * What is true is that the key which opens this ledger is not on this machine, which is exactly
 * what `missing` says.
 *
 * Everything else lands on `failed`, and its text is the failure's own: the `cause` when there is
 * one — the driver's text, which is what makes a full disk read as a full disk — and otherwise the
 * error's own message. The fallback is not decoration. The two failures this path exists for,
 * `migrate-encryption.ts`'s "The encrypted copy does not match the plaintext ledger: …" and
 * `db-key.ts`'s refusal to store a key it cannot protect, are both thrown *without* a cause, so
 * reading only the cause produced "The ledger could not be opened on this machine." and dropped
 * the one sentence that says why.
 */
export function asRefusal(error: unknown): LedgerRefusal {
  if (error instanceof LedgerUnopenableError) {
    return { reason: error.reason, message: error.message }
  }

  if (error instanceof LedgerKeyError) {
    return {
      reason: 'missing',
      message: 'The key stored on this machine did not open this ledger.'
    }
  }

  const cause = error instanceof Error ? error.cause : null
  const detail =
    cause instanceof Error ? cause.message : error instanceof Error ? error.message : null
  return {
    reason: 'failed',
    message: detail
      ? `The ledger could not be opened on this machine (${detail}).`
      : 'The ledger could not be opened on this machine.'
  }
}

/**
 * One line naming a refused launch, for stderr.
 *
 * Its own function for the same reason `asRefusal` is: a refused launch printed nothing that named
 * the refusal. The result went only into `ledgerStatus.refusal`, and nothing renders that until
 * Task 8's screens exist — so the whole of what the runtime said was the renderer's "No handler
 * registered for 'items:list'", a sentence about a missing handler, from a process whose ledger
 * never opened. The reason is carried as well as the message, because two refusals that read
 * similarly are still two different machines to fix.
 */
export function refusalLine(refusal: LedgerRefusal): string {
  return `Vapebar did not open the ledger (${refusal.reason}): ${refusal.message}`
}
