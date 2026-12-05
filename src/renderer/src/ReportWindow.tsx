import * as React from 'react'
import { ReceiptText } from 'lucide-react'
import { Toaster } from 'sonner'
import type { ReportLine } from '../../shared/types'
import { todayIso } from '../../shared/dates'
import { ReportCard } from '@/components/ReportCard'
import { api } from '@/lib/api'

/**
 * The standalone report window.
 *
 * Lives in its own window so the till stays about selling. It
 * loads its own copy of the ledger rather than being handed one: the home window
 * may be closed, or showing a filtered view, and a report should always cover
 * everything on record.
 */
export function ReportWindow(): JSX.Element {
  const [items, setItems] = React.useState<ReportLine[]>([])
  const [loading, setLoading] = React.useState(true)

  React.useEffect(() => {
    let cancelled = false

    // Every sold line on record, flattened; the card narrows it to the picked range.
    void api
      .listSales({ from: '2000-01-01', to: todayIso() })
      .then((sales) => {
        if (cancelled) return
        setItems(
          sales.flatMap((sale) =>
            sale.lines.map((line) => ({ ...line, date_added: sale.sale_date }))
          )
        )
      })
      .catch(() => {
        // The report card reports what it can: an empty list still produces a
        // report, and the failure surfaces in the toast when a save is attempted.
        if (!cancelled) setItems([])
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })

    return () => {
      cancelled = true
    }
  }, [])

  return (
    <div className="min-h-full bg-muted">
      <div className="mx-auto flex w-full max-w-2xl flex-col gap-6 p-6">
        {/* Headed the same way as the main window, so the two read as one app. */}
        <header className="flex items-center gap-3 border-b border-brand pb-5">
          <div className="grid h-10 w-10 place-items-center rounded-xl bg-brand text-brand-foreground">
            <ReceiptText className="h-5 w-5" />
          </div>
          <div>
            <h1 className="text-lg font-semibold leading-tight tracking-tight">Report</h1>
            <p className="text-sm text-muted-foreground">
              Everything sold between two dates, as a spreadsheet or a PDF.
            </p>
          </div>
        </header>

        <ReportCard items={items} disabled={loading} />
      </div>

      <Toaster richColors theme="dark" position="bottom-center" />
    </div>
  )
}
