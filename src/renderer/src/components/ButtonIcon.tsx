import * as React from 'react'
import { Orb } from '@/components/Orb'

/**
 * The leading slot of a button that swaps its icon for the loading orb.
 *
 * The slot is 20px whether it holds a 16px lucide icon or the 20px orb canvas.
 * Without that fixed box, going busy changes the button's width by 4px the
 * instant work starts — which the eye reads as the button twitching sideways,
 * not as progress. Every button that can go busy uses this, so none of them can
 * reintroduce the jump one at a time.
 *
 * The margin lives here too: it is part of the slot's footprint, so call sites
 * only supply the icon and never a `mr-*` of their own.
 */
export function ButtonIcon({
  busy,
  children
}: {
  busy: boolean
  /** The resting icon. Sized by the caller; 16px (`h-4 w-4`) matches the orb. */
  children: React.ReactNode
}): JSX.Element {
  return (
    <span className="mr-2 grid h-5 w-5 shrink-0 place-items-center">
      {busy ? <Orb state="working" size={20} /> : children}
    </span>
  )
}
