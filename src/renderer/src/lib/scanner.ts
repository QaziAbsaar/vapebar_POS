/// <reference lib="dom" />
import * as React from 'react'

/**
 * Tells a barcode scanner from a person typing. A USB scanner "types" the code a few
 * milliseconds per key and ends with Enter; people are much slower.
 *
 * Calibration knobs: raise MAX_GAP_MS if a slow scanner is missed, lower it if fast
 * typing is ever mistaken for a scan.
 */
export const MAX_GAP_MS = 40
export const MIN_LENGTH = 6

export interface ScanDetector {
  /** Feed one key. Returns the scanned code when this key completes a scan, else null. */
  feed(key: string, at: number): string | null
}

export function createScanDetector(maxGap = MAX_GAP_MS, minLength = MIN_LENGTH): ScanDetector {
  let buffer = ''
  let last = -Infinity
  return {
    feed(key, at) {
      const fast = at - last <= maxGap
      last = at
      if (key === 'Enter') {
        const code = fast && buffer.length >= minLength ? buffer : null
        buffer = ''
        return code
      }
      if (key.length !== 1) return null
      buffer = fast ? buffer + key : key
      return null
    }
  }
}

/** Removes a scanned code that also landed in whatever input had focus. */
function stripFromFocusedInput(code: string): void {
  const el = document.activeElement
  if (!(el instanceof HTMLInputElement) || !el.value.endsWith(code)) return
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
  setter.call(el, el.value.slice(0, -code.length))
  el.dispatchEvent(new Event('input', { bubbles: true }))
}

/** Calls `onScan` for every scan, wherever the cursor is. Off while `enabled` is false. */
export function useScanner(onScan: (code: string) => void, enabled = true): void {
  const handler = React.useRef(onScan)
  handler.current = onScan

  React.useEffect(() => {
    if (!enabled) return
    const detector = createScanDetector()
    const onKey = (event: KeyboardEvent): void => {
      const code = detector.feed(event.key, event.timeStamp)
      if (code === null) return
      event.preventDefault()
      event.stopPropagation()
      stripFromFocusedInput(code)
      handler.current(code)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [enabled])
}
