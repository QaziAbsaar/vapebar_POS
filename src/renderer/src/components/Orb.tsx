import { ThinkingOrb, type OrbState } from 'thinking-orbs'

/**
 * The app's loading indicator.
 *
 * A thin wrapper rather than the library component used directly, for two
 * reasons: the theme is pinned in one place, and every call site gets the same
 * accessibility treatment.
 *
 * The library ships nine animations tuned for AI assistant UIs. Only two of them
 * describe anything this app does, and those are the only two used:
 *
 * - `searching` — a scan sweeping a dotted globe. Reads as "looking through your
 *   records", which is exactly what loading the ledger is.
 * - `working`   — particles on tilted orbits. The generic busy state, for a
 *   button that is mid-save.
 *
 * The other seven (`solving`, `listening`, `connecting`, `weaving`, `composing`,
 * `breathing`, `shaping`) have no counterpart here and are deliberately unused.
 */
export function Orb({
  state = 'working',
  size = 20,
  label
}: {
  state?: OrbState
  /** 64 for a large empty area, 20 to sit inline beside text. */
  size?: 64 | 20
  /** Screen-reader text. Omit when the orb sits beside a visible label. */
  label?: string
}): JSX.Element {
  return (
    <ThinkingOrb
      state={state}
      size={size}
      /*
       * Pinned rather than left on the default 'auto'. The app is light-only, so
       * on a machine set to dark mode 'auto' would resolve to the dark palette and
       * draw light ink on our white cards: an invisible orb. Pinning also skips the
       * MutationObserver and matchMedia subscription 'auto' installs.
       */
      theme="light"
      // Every current use sits next to a visible label, so the orb is decoration
      // unless a caller asks for it to be announced.
      {...(label ? { 'aria-label': label } : { 'aria-hidden': true })}
    />
  )
}
