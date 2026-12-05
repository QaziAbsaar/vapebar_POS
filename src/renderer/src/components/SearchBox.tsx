import { Search, X } from 'lucide-react'
import { Input } from '@/components/ui/input'

interface SearchBoxProps {
  value: string
  onChange: (value: string) => void
  /** Number of rows currently shown, used for the "3 of 40" hint. */
  resultCount: number
  totalCount: number
}

export function SearchBox({
  value,
  onChange,
  resultCount,
  totalCount
}: SearchBoxProps): JSX.Element {
  const active = value.trim().length > 0

  return (
    <div className="flex items-center gap-3">
      <div className="relative flex-1">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
        <Input
          value={value}
          onChange={(event) => onChange(event.target.value)}
          placeholder="Search items by name…"
          aria-label="Search items by name"
          className="pl-9 pr-9"
        />
        {active ? (
          <button
            type="button"
            onClick={() => onChange('')}
            aria-label="Clear search"
            className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground transition-colors hover:text-foreground"
          >
            <X className="h-4 w-4" />
          </button>
        ) : null}
      </div>

      {active ? (
        <span className="whitespace-nowrap text-sm text-muted-foreground">
          {resultCount} of {totalCount}
        </span>
      ) : null}
    </div>
  )
}
