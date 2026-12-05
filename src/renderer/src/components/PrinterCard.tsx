import * as React from 'react'
import { Printer } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { api } from '@/lib/api'

type PrinterInfo = { name: string; displayName: string; isDefault: boolean }

/** Picks the printer receipts, refund slips and day-close slips go to. */
export function PrinterCard(): JSX.Element {
  const [printers, setPrinters] = React.useState<PrinterInfo[]>([])
  const [selected, setSelected] = React.useState('')

  React.useEffect(() => {
    void api
      .listPrinters()
      .then((r) => {
        setPrinters(r.printers)
        setSelected(r.selected ?? '')
      })
      .catch((error) => toast.error(error instanceof Error ? error.message : String(error)))
  }, [])

  async function choose(name: string): Promise<void> {
    setSelected(name)
    await api.setReceiptPrinter(name || null)
    toast.success(name ? `Receipts will print on ${name}` : 'Receipts will print on the system default printer')
  }

  async function test(): Promise<void> {
    const r = await api.testPrint()
    if ('error' in r) toast.error('Test print failed', { description: r.error })
    else toast.success('Test receipt sent')
  }

  const missing = selected && !printers.some((p) => p.name === selected)

  return (
    <div className="flex flex-col gap-3 rounded-lg border bg-background p-4 text-sm">
      <h2 className="flex items-center gap-2 font-semibold">
        <Printer className="h-4 w-4" /> Receipt printer
      </h2>
      <div className="flex flex-wrap items-center gap-2">
        <select
          value={selected}
          onChange={(e) => void choose(e.target.value)}
          aria-label="Receipt printer"
          className="h-9 min-w-72 rounded-md border border-input bg-transparent px-3 text-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
        >
          <option value="">System default printer</option>
          {printers.map((p) => (
            <option key={p.name} value={p.name}>
              {p.displayName}
              {p.isDefault ? ' (default)' : ''}
            </option>
          ))}
          {missing ? <option value={selected}>{selected} (not connected)</option> : null}
        </select>
        <Button variant="outline" onClick={() => void test()}>
          Test print
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">
        Pick the 80mm thermal printer. In its driver settings, set the paper to the 80mm roll.
      </p>
    </div>
  )
}
