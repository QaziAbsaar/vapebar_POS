import * as React from 'react'
import { FileSpreadsheet, FileText } from 'lucide-react'
import { toast } from 'sonner'
import {
  describeRange,
  filterItemsByRange,
  validateDateRange,
  type DateRange
} from '../../../shared/report'
import { grandTotalCents, totalUnits } from '../../../shared/totals'
import type { ReportLine as Item } from '../../../shared/types'
import { DatePickerField } from '@/components/DatePickerField'
import { ButtonIcon } from '@/components/ButtonIcon'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { api } from '@/lib/api'
import { dateToIso, formatCents, isoToDate, todayIso } from '@/lib/format'
import { useDelayedFlag } from '@/lib/useDelayedFlag'

type Format = 'excel' | 'pdf'

/** Either a usable range, or the sentence explaining why there is not one yet. */
type ParsedRange = { ok: true; range: DateRange } | { ok: false; error: string }

interface ReportCardProps {
  items: Item[]
  disabled: boolean
}

/**
 * Picks a date range and writes a report covering it to the Desktop.
 *
 * The card previews what the chosen range contains before anything is written,
 * so an empty report is never a surprise.
 */
export function ReportCard({ items, disabled }: ReportCardProps): JSX.Element {
  const [from, setFrom] = React.useState<Date | undefined>(() => isoToDate(todayIso()))
  const [to, setTo] = React.useState<Date | undefined>(() => isoToDate(todayIso()))
  const [busy, setBusy] = React.useState<Format | null>(null)
  // A small report writes in well under a frame budget, so the indicator waits to
  // see whether this is one of those before showing itself.
  const showOrb = useDelayedFlag(busy !== null)

  const oldest = React.useMemo(
    () =>
      items.reduce<string | null>(
        (earliest, item) =>
          earliest === null || item.date_added < earliest ? item.date_added : earliest,
        null
      ),
    [items]
  )

  // Widen the start date to cover the oldest item on record. It only ever moves
  // backwards, so a date the user has chosen is never overwritten.
  React.useEffect(() => {
    if (!oldest) return
    setFrom((current) => {
      if (current && dateToIso(current) <= oldest) return current
      return isoToDate(oldest) ?? current
    })
  }, [oldest])

  const parsed = React.useMemo<ParsedRange>(() => {
    if (!from || !to) return { ok: false, error: 'Pick both a start and an end date.' }
    try {
      return { ok: true, range: validateDateRange({ from: dateToIso(from), to: dateToIso(to) }) }
    } catch (cause) {
      return {
        ok: false,
        error: cause instanceof Error ? cause.message : 'Please check the dates.'
      }
    }
  }, [from, to])

  const preview = React.useMemo(() => {
    if (!parsed.ok) return null
    const rows = filterItemsByRange(items, parsed.range)
    return { rows: rows.length, units: totalUnits(rows), cents: grandTotalCents(rows) }
  }, [items, parsed])

  async function save(format: Format): Promise<void> {
    if (!parsed.ok) {
      toast.error('Could not create the report', { description: parsed.error })
      return
    }

    setBusy(format)
    try {
      const result =
        format === 'excel'
          ? await api.exportReportExcel(parsed.range)
          : await api.exportReportPdf(parsed.range)

      if ('error' in result) {
        toast.error('Could not create the report', { description: result.error })
      } else {
        toast.success(format === 'excel' ? 'Report saved as Excel' : 'Report saved as PDF', {
          description: result.path
        })
      }
    } catch (cause) {
      toast.error('Could not create the report', {
        description: cause instanceof Error ? cause.message : 'Please try again.'
      })
    } finally {
      setBusy(null)
    }
  }

  const blocked = disabled || busy !== null || !parsed.ok

  return (
    <Card>
      {/* No card heading: the window this lives in already names itself. */}
      <CardContent className="space-y-5 pt-6">
        <div className="grid gap-5 sm:grid-cols-2">
          <DatePickerField id="report-from" label="From" value={from} onChange={setFrom} />
          <DatePickerField id="report-to" label="To" value={to} onChange={setTo} />
        </div>

        <p className="text-sm text-muted-foreground" role="status">
          {parsed.ok && preview ? (
            <>
              Covers <span className="font-medium text-foreground">{preview.rows}</span>{' '}
              {preview.rows === 1 ? 'row' : 'rows'} ·{' '}
              <span className="font-medium text-foreground">{preview.units}</span>{' '}
              {preview.units === 1 ? 'unit' : 'units'} ·{' '}
              <span className="font-medium text-foreground">{formatCents(preview.cents)}</span> for{' '}
              {describeRange(parsed.range)}.
            </>
          ) : (
            <span className="text-destructive">
              {parsed.ok ? 'Please check the dates.' : parsed.error}
            </span>
          )}
        </p>

        <div className="flex flex-col gap-2 sm:flex-row">
          <Button type="button" variant="outline" onClick={() => void save('excel')} disabled={blocked}>
            <ButtonIcon busy={busy === 'excel' && showOrb}>
              <FileSpreadsheet className="h-4 w-4" />
            </ButtonIcon>
            Save as Excel
          </Button>
          <Button type="button" variant="outline" onClick={() => void save('pdf')} disabled={blocked}>
            <ButtonIcon busy={busy === 'pdf' && showOrb}>
              <FileText className="h-4 w-4" />
            </ButtonIcon>
            Save as PDF
          </Button>
        </div>
      </CardContent>
    </Card>
  )
}
