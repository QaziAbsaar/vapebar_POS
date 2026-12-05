import * as React from 'react'
import { Printer, RotateCcw, Search } from 'lucide-react'
import { toast } from 'sonner'
import { todayIso } from '../../../shared/dates'
import { lineTotalCents, refundCents } from '../../../shared/totals'
import type { DayClose, PaymentMethod, Sale } from '../../../shared/types'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { api } from '@/lib/api'
import { formatCents, parsePriceToCents } from '@/lib/format'
import { cn } from '@/lib/utils'

const PAYMENT_LABEL: Record<PaymentMethod, string> = { cash: 'Cash', online: 'Online' }
const METHODS = Object.keys(PAYMENT_LABEL) as PaymentMethod[]

interface SalesProps {
  /** Called after a return, so stock on screen is re-read. */
  onChanged(): void
}

async function printed(result: Promise<{ path: string } | { error: string }>, what: string): Promise<void> {
  const r = await result
  if ('error' in r) toast.error(`${what} not printed`, { description: r.error })
}

/** A day's sales, its cash-up, and returns against any receipt. */
export function Sales({ onChanged }: SalesProps): JSX.Element {
  const [date, setDate] = React.useState(todayIso())
  const [day, setDay] = React.useState<DayClose | null>(null)
  const [sales, setSales] = React.useState<Sale[]>([])
  const [open, setOpen] = React.useState<Sale | null>(null)
  const [lookup, setLookup] = React.useState('')
  const [counted, setCounted] = React.useState('')

  const load = React.useCallback(async (): Promise<void> => {
    try {
      const [d, s] = await Promise.all([api.dayClose(date), api.listSales({ from: date, to: date })])
      setDay(d)
      setSales(s)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
    }
  }, [date])

  React.useEffect(() => {
    void load()
  }, [load])

  async function findReceipt(): Promise<void> {
    const id = Number(lookup.trim().replace(/^#/, ''))
    const sale = Number.isInteger(id) && id > 0 ? await api.getSale(id) : null
    if (!sale) toast.error(`No receipt #${lookup.trim()}`)
    else setOpen(sale)
  }

  let countedCents: number | null = null
  try {
    countedCents = counted.trim() ? parsePriceToCents(counted) : null
  } catch {
    countedCents = null
  }

  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_28rem]">
      <section className="flex flex-col gap-4">
        <div className="flex flex-wrap items-end gap-3">
          <label className="flex flex-col gap-1 text-sm">
            Day
            <Input type="date" value={date} max={todayIso()} onChange={(e) => e.target.value && setDate(e.target.value)} className="w-44 bg-background" />
          </label>
          <div className="flex items-end gap-2">
            <label className="flex flex-col gap-1 text-sm">
              Receipt #
              <Input
                value={lookup}
                onChange={(e) => setLookup(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && void findReceipt()}
                inputMode="numeric"
                className="w-32 bg-background"
                placeholder="e.g. 42"
              />
            </label>
            <Button variant="outline" onClick={() => void findReceipt()}>
              <Search /> Open
            </Button>
          </div>
        </div>

        <div className="rounded-lg border bg-background">
          <table className="w-full text-sm">
            <thead className="border-b text-left text-muted-foreground">
              <tr>
                <th className="px-4 py-2 font-medium">#</th>
                <th className="py-2 font-medium">Time</th>
                <th className="py-2 font-medium">Items</th>
                <th className="py-2 font-medium">Paid</th>
                <th className="px-4 py-2 text-right font-medium">Total</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {sales.map((s) => (
                <tr
                  key={s.id}
                  onClick={() => setOpen(s)}
                  className={cn('cursor-pointer hover:bg-accent', open?.id === s.id && 'bg-accent')}
                >
                  <td className="px-4 py-2 tabular-nums">{s.id}</td>
                  <td className="py-2 tabular-nums">{s.created_at.slice(11)}</td>
                  <td className="py-2">{s.lines.reduce((n, l) => n + l.quantity, 0)}</td>
                  <td className="py-2">{PAYMENT_LABEL[s.payment]}</td>
                  <td className="px-4 py-2 text-right tabular-nums">
                    {formatCents(s.total)}
                    {s.refunded > 0 ? (
                      <span className="block text-xs text-destructive">−{formatCents(s.refunded)} refunded</span>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {sales.length === 0 ? (
            <p className="py-6 text-center text-sm text-muted-foreground">No sales on this day.</p>
          ) : null}
        </div>
      </section>

      <aside className="flex flex-col gap-4">
        {open ? (
          <ReturnPanel
            key={`${open.id}-${open.refunded}`}
            sale={open}
            onDone={async () => {
              setOpen(await api.getSale(open.id))
              await load()
              onChanged()
            }}
          />
        ) : null}

        {day ? (
          <div className="flex flex-col gap-3 rounded-lg border bg-background p-4 text-sm">
            <div className="flex items-center justify-between">
              <h2 className="font-semibold">Day close · {day.date}</h2>
              <Button size="sm" variant="outline" onClick={() => void printed(api.printDayClose(day.date), 'Day close')}>
                <Printer /> Print
              </Button>
            </div>
            <Row label="Sales" value={String(day.sales)} />
            <Row label="Gross" value={formatCents(day.gross)} />
            <Row label="Discounts" value={formatCents(-day.discounts)} />
            <div className="border-t pt-2 font-medium">Taken</div>
            {METHODS.map((m) => (
              <Row key={m} label={PAYMENT_LABEL[m]} value={formatCents(day.takings[m])} />
            ))}
            {day.returns > 0 ? (
              <>
                <div className="border-t pt-2 font-medium">Refunded ({day.returns})</div>
                {METHODS.filter((m) => day.refunds[m] > 0).map((m) => (
                  <Row key={m} label={PAYMENT_LABEL[m]} value={formatCents(-day.refunds[m])} />
                ))}
              </>
            ) : null}
            <div className="flex justify-between border-t pt-3 text-lg font-semibold">
              <span>Cash in drawer</span>
              <span className="tabular-nums">{formatCents(day.cashExpected)}</span>
            </div>
            <label className="flex items-center justify-between gap-4">
              Cash counted (Rs)
              <Input value={counted} onChange={(e) => setCounted(e.target.value)} inputMode="decimal" className="w-32 text-right" />
            </label>
            {countedCents !== null ? (
              <Row
                label={countedCents === day.cashExpected ? 'Drawer matches' : countedCents > day.cashExpected ? 'Over by' : 'Short by'}
                value={formatCents(Math.abs(countedCents - day.cashExpected))}
                className={countedCents < day.cashExpected ? 'font-medium text-destructive' : 'font-medium'}
              />
            ) : null}
            <p className="text-xs text-muted-foreground">
              Cash from this day&apos;s sales less cash refunds. Add your opening float when counting.
            </p>
          </div>
        ) : null}
      </aside>
    </div>
  )
}

function Row({ label, value, className }: { label: string; value: string; className?: string }): JSX.Element {
  return (
    <div className={cn('flex justify-between', className)}>
      <span>{label}</span>
      <span className="tabular-nums">{value}</span>
    </div>
  )
}

/** Pick how many of each line come back; the refund goes out the way the sale was paid. */
function ReturnPanel({ sale, onDone }: { sale: Sale; onDone(): Promise<void> }): JSX.Element {
  const [qty, setQty] = React.useState<Record<number, number>>({})
  const [reason, setReason] = React.useState('')
  const [saving, setSaving] = React.useState(false)

  const value = sale.lines.reduce((sum, l) => sum + lineTotalCents(l.price, qty[l.id] ?? 0), 0)
  const all = sale.lines.every((l) => l.quantity - l.returned === (qty[l.id] ?? 0))
  const amount = refundCents(value, sale, all)
  const anything = Object.values(qty).some((n) => n > 0)
  const fullyReturned = sale.lines.every((l) => l.returned >= l.quantity)

  async function submit(): Promise<void> {
    setSaving(true)
    try {
      const ret = await api.createReturn({
        sale_id: sale.id,
        lines: Object.entries(qty)
          .filter(([, n]) => n > 0)
          .map(([id, quantity]) => ({ id: Number(id), quantity })),
        reason: reason || null
      })
      toast.success(`Refund #${ret.id}: give back ${formatCents(ret.amount)} by ${PAYMENT_LABEL[ret.payment]}`)
      void printed(api.printRefund(ret.id), 'Refund slip')
      await onDone()
    } catch (error) {
      toast.error('Return not saved', { description: error instanceof Error ? error.message : String(error) })
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="flex flex-col gap-3 rounded-lg border bg-background p-4 text-sm">
      <div className="flex items-center justify-between">
        <h2 className="font-semibold">
          Receipt #{sale.id} · {sale.created_at}
        </h2>
        <Button size="sm" variant="ghost" onClick={() => void printed(api.printReceipt(sale.id, null), 'Receipt')}>
          <Printer /> Reprint
        </Button>
      </div>
      <p className="text-muted-foreground">
        Paid {formatCents(sale.total)} by {PAYMENT_LABEL[sale.payment]}
        {sale.discount > 0 ? ` (after ${formatCents(sale.discount)} discount)` : ''}
        {sale.refunded > 0 ? ` · ${formatCents(sale.refunded)} already refunded` : ''}
      </p>

      <ul className="flex flex-col divide-y">
        {sale.lines.map((l) => {
          const left = l.quantity - l.returned
          return (
            <li key={l.id} className="flex items-center gap-3 py-2">
              <div className="min-w-0 flex-1">
                <p className="font-medium">{l.item_name}</p>
                <p className="text-xs text-muted-foreground tabular-nums">
                  {l.quantity} × {formatCents(l.price)}
                  {l.returned > 0 ? ` · ${l.returned} returned` : ''}
                </p>
              </div>
              {left > 0 ? (
                <label className="flex items-center gap-2 text-xs">
                  Return
                  <Input
                    type="number"
                    min={0}
                    max={left}
                    value={qty[l.id] ?? 0}
                    onChange={(e) =>
                      setQty({ ...qty, [l.id]: Math.max(0, Math.min(left, Math.floor(Number(e.target.value)) || 0)) })
                    }
                    className="h-8 w-16"
                    aria-label={`Units of ${l.item_name} to return`}
                  />
                </label>
              ) : (
                <span className="text-xs text-muted-foreground">Returned</span>
              )}
            </li>
          )
        })}
      </ul>

      {fullyReturned ? (
        <p className="text-muted-foreground">Everything on this receipt has been returned.</p>
      ) : (
        <>
          <div className="flex gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => setQty(Object.fromEntries(sale.lines.map((l) => [l.id, l.quantity - l.returned])))}
            >
              Return all
            </Button>
            <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Reason (optional)" className="h-8" />
          </div>
          <Button variant="destructive" disabled={!anything || saving} onClick={() => void submit()}>
            <RotateCcw /> Refund {formatCents(amount)} by {PAYMENT_LABEL[sale.payment]}
          </Button>
        </>
      )}
    </div>
  )
}
