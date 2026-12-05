import type { Category } from '../../../shared/types'
import { cn } from '@/lib/utils'

/**
 * A small drawing of each kind of item, in the logo's style: saffron body, haze details,
 * on a 48-unit grid. Drawn rather than photographed so every item has one from the start.
 */
const SHAPES: Record<Category, JSX.Element> = {
  disposable: (
    <>
      <rect x="18" y="6" width="12" height="6" rx="3" className="fill-foreground/80" />
      <rect x="15" y="10" width="18" height="32" rx="7" className="fill-primary" />
      <rect x="21" y="34" width="6" height="2.5" rx="1.25" className="fill-muted" />
    </>
  ),
  device: (
    <>
      <rect x="17" y="4" width="14" height="12" rx="4" className="fill-foreground/80" />
      <rect x="20" y="8" width="8" height="5" rx="1.5" className="fill-primary/70" />
      <rect x="13" y="15" width="22" height="28" rx="6" className="fill-primary" />
      <circle cx="24" cy="25" r="3" className="fill-muted" />
    </>
  ),
  pod: (
    <>
      <rect x="20" y="6" width="8" height="6" rx="2" className="fill-foreground/80" />
      <path d="M14 14a4 4 0 0 1 4-4h12a4 4 0 0 1 4 4v22a6 6 0 0 1-6 6h-8a6 6 0 0 1-6-6z" className="fill-primary" />
      <rect x="19" y="18" width="10" height="14" rx="3" className="fill-foreground/30" />
      <rect x="19" y="25" width="10" height="7" rx="3" className="fill-foreground/70" />
    </>
  ),
  coil: (
    <>
      <rect x="17" y="6" width="14" height="36" rx="4" className="fill-primary" />
      <path d="M17 16h14M17 22h14M17 28h14M17 34h14" strokeWidth="2.5" className="stroke-muted" />
      <rect x="21" y="4" width="6" height="4" rx="1.5" className="fill-foreground/80" />
      <rect x="21" y="40" width="6" height="4" rx="1.5" className="fill-foreground/80" />
    </>
  ),
  'e-liquid': (
    <>
      <path d="M21 4h6l1 8h-8z" className="fill-foreground/80" />
      <rect x="18" y="11" width="12" height="6" rx="2" className="fill-foreground/80" />
      <rect x="13" y="16" width="22" height="27" rx="5" className="fill-primary" />
      <rect x="17" y="23" width="14" height="10" rx="2" className="fill-muted/70" />
    </>
  ),
  accessory: (
    <>
      <rect x="10" y="16" width="26" height="16" rx="4" className="fill-primary" />
      <rect x="36" y="21" width="4" height="6" rx="1.5" className="fill-foreground/80" />
      <path d="M24 18l-5 7h5l-2 5 6-8h-5z" className="fill-muted" />
    </>
  ),
  refill: (
    <path d="M24 6c6 9 12 15 12 23a12 12 0 0 1-24 0c0-8 6-14 12-23z" className="fill-primary" />
  )
}

export function ItemPicture({ category, className }: { category: Category; className?: string }): JSX.Element {
  return (
    <svg
      viewBox="0 0 48 48"
      aria-hidden
      fill="none"
      strokeLinecap="round"
      className={cn('h-10 w-10 shrink-0 rounded-md bg-muted p-1', className)}
    >
      {SHAPES[category]}
    </svg>
  )
}
