import * as React from 'react'
import { CalendarIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Calendar } from '@/components/ui/calendar'
import { Label } from '@/components/ui/label'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { dateToIso, formatDate } from '@/lib/format'

interface DatePickerFieldProps {
  id: string
  label: string
  value: Date | undefined
  onChange: (date: Date) => void
}

/**
 * A labelled date field: a button showing the chosen day that opens a calendar.
 *
 * Shared by the item form and the report card so the two cannot drift apart.
 */
export function DatePickerField({
  id,
  label,
  value,
  onChange
}: DatePickerFieldProps): JSX.Element {
  const [open, setOpen] = React.useState(false)

  return (
    <div className="space-y-2">
      <Label htmlFor={id}>{label}</Label>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button
            id={id}
            type="button"
            variant="outline"
            className="w-full justify-start text-left font-normal"
          >
            <CalendarIcon className="mr-2 h-4 w-4" />
            {value ? formatDate(dateToIso(value)) : 'Pick a date'}
          </Button>
        </PopoverTrigger>
        <PopoverContent
          className="w-auto p-0"
          align="start"
          // Radix flips the popover to the roomier side, but when neither side
          // fits — a 287px calendar in a 560px-tall report window — it overflows
          // and the month heading is cropped off the window edge. Padding the
          // collision boundary and capping to the height Radix reports available
          // makes it scroll in that case instead of losing the top of the
          // calendar. Measured: 36px of the calendar was off-screen before.
          collisionPadding={8}
          style={{ maxHeight: 'var(--radix-popper-available-height)', overflowY: 'auto' }}
        >
          <Calendar
            mode="single"
            selected={value}
            onSelect={(next) => {
              // A deselect click leaves the field on its previous day rather than
              // blanking it; the report always needs both ends.
              if (!next) return
              onChange(next)
              setOpen(false)
            }}
            initialFocus
          />
        </PopoverContent>
      </Popover>
    </div>
  )
}
