import * as React from 'react'

/**
 * True only once `active` has been true for `delayMs`.
 *
 * Work that finishes in a few milliseconds should show nothing at all: an
 * indicator that appears and vanishes inside two frames reads as a glitch rather
 * than as feedback. Waiting a moment before revealing one means it only ever
 * appears for a wait long enough to be worth explaining, and once it does appear
 * it stays for the rest of the wait rather than blinking out.
 *
 * Returning to inactive resets the clock, so a second short wait does not inherit
 * the first one's elapsed time.
 */
export function useDelayedFlag(active: boolean, delayMs = 300): boolean {
  const [elapsed, setElapsed] = React.useState(false)

  React.useEffect(() => {
    if (!active) {
      setElapsed(false)
      return
    }

    const timer = setTimeout(() => setElapsed(true), delayMs)
    return () => clearTimeout(timer)
  }, [active, delayMs])

  return active && elapsed
}
