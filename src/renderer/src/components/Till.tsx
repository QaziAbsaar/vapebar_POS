import * as React from 'react'
import { Droplet, Minus, Plus, Printer, ScanBarcode, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { tracksStock, type Brand, type PaymentMethod, type Product, type Sale } from '../../../shared/types'
import { ItemDialog, type ItemTarget } from '@/components/ItemDialogs'
import { ItemPicture } from '@/components/ItemPicture'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { api } from '@/lib/api'
import {
  addToCart,
  cartSubtotal,
  fullLabel,
  searchProducts,
  setQuantity,
  type CartLine
} from '@/lib/cart'
import { formatCents, parsePriceToCents } from '@/lib/format'
import { useScanner } from '@/lib/scanner'
import { cn } from '@/lib/utils'

interface TillProps {
  products: Product[]
  brands: Brand[]
  /** Called after a sale, so stock on screen is re-read. */
  onSold(): void
}

const PAYMENTS: { value: PaymentMethod; label: string }[] = [
  { value: 'cash', label: 'Cash' },
  { value: 'online', label: 'Online' }
]

/** Money field: blank is zero, anything unparseable is null. */
function cents(raw: string): number | null {
  if (!raw.trim()) return 0
  try {
    return parsePriceToCents(raw)
  } catch {
    return null
  }
}

async function print(sale: Sale, tendered: number | null): Promise<void> {
  const result = await api.printReceipt(sale.id, tendered)
  if ('error' in result) {
    toast.error('Sale saved, receipt not printed', {
      description: result.error,
      action: { label: 'Reprint', onClick: () => void print(sale, tendered) }
    })
  }
}

/**
 * The counter screen. Scanning works wherever the cursor is: a known item goes on the
 * bill, an unknown barcode opens "New item" and goes on the bill once saved. F12 charges.
 */
export function Till({ products, brands, onSold }: TillProps): JSX.Element {
  const [query, setQuery] = React.useState('')
  const [cart, setCart] = React.useState<CartLine[]>([])
  const [discountRaw, setDiscountRaw] = React.useState('')
  const [tenderedRaw, setTenderedRaw] = React.useState('')
  const [payment, setPayment] = React.useState<PaymentMethod>('cash')
  const [saving, setSaving] = React.useState(false)
  const [lastSale, setLastSale] = React.useState<{ sale: Sale; tendered: number | null } | null>(null)
  const [newItem, setNewItem] = React.useState<ItemTarget | null>(null)
  const [showDiscount, setShowDiscount] = React.useState(false)
  const scanRef = React.useRef<HTMLInputElement>(null)

  const refills = products.filter((p) => !tracksStock(p))
  const results = React.useMemo(() => searchProducts(products, query).slice(0, 8), [products, query])
  const subtotal = cartSubtotal(cart)
  const discount = cents(discountRaw)
  const total = discount === null ? subtotal : subtotal - discount
  // undefined: not entered; null: entered but not a number.
  const tenderedParsed = payment === 'cash' && tenderedRaw.trim() ? cents(tenderedRaw) : undefined
  const tendered = tenderedParsed ?? null
  const discountBad = discount === null || discount > subtotal
  const tenderedShort = tenderedParsed === null || (tendered !== null && tendered < total)

  const focusScan = (): void => scanRef.current?.focus()

  // Products are re-read after each sale; keep cart lines pointing at fresh stock.
  React.useEffect(() => {
    setCart((current) =>
      current
        .map((l) => ({ ...l, product: products.find((p) => p.id === l.product.id) ?? l.product }))
        .filter((l) => products.some((p) => p.id === l.product.id))
    )
  }, [products])

  function add(product: Product): void {
    const next = addToCart(cart, product)
    if (next === cart) {
      toast.warning(`No more stock of ${fullLabel(product)}`)
    } else {
      setCart(next)
    }
    setQuery('')
    focusScan()
  }

  useScanner((code) => {
    const known = products.find((p) => p.barcode === code)
    if (known) add(known)
    else setNewItem({ barcode: code })
  }, newItem === null)

  function onScanKey(event: React.KeyboardEvent<HTMLInputElement>): void {
    if (event.key !== 'Enter' || !query.trim()) return
    event.preventDefault()
    if (results.length === 1) add(results[0]!)
    else if (results.length === 0) {
      setNewItem({ barcode: /^\d{6,}$/.test(query.trim()) ? query.trim() : null })
      setQuery('')
    }
  }

  const charge = React.useCallback(async (): Promise<void> => {
    if (saving || cart.length === 0 || discountBad || tenderedShort || discount === null) return
    setSaving(true)
    try {
      const sale = await api.createSale({
        lines: cart.map((l) => ({ product_id: l.product.id, quantity: l.quantity })),
        discount,
        payment,
        note: null
      })
      toast.success(`Sale #${sale.id} · ${formatCents(sale.total)}`, {
        description:
          tendered !== null ? `Change: ${formatCents(tendered - sale.total)}` : undefined
      })
      setLastSale({ sale, tendered })
      setCart([])
      setDiscountRaw('')
      setShowDiscount(false)
      setTenderedRaw('')
      setPayment('cash')
      onSold()
      void print(sale, tendered)
    } catch (error) {
      toast.error('Sale not saved', {
        description: error instanceof Error ? error.message : String(error)
      })
    } finally {
      setSaving(false)
      focusScan()
    }
  }, [saving, cart, discountBad, tenderedShort, discount, payment, tendered, onSold])

  React.useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'F12') {
        event.preventDefault()
        void charge()
      } else if (event.key === 'F2') {
        event.preventDefault()
        focusScan()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [charge])

  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_28rem]">
      <section className="flex flex-col gap-3">
        <div className="relative">
          <ScanBarcode className="pointer-events-none absolute left-3 top-1/2 h-5 w-5 -translate-y-1/2 text-muted-foreground" />
          <Input
            ref={scanRef}
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={onScanKey}
            placeholder="Just scan, or type a name to find it"
            aria-label="Scan or search products"
            className="h-12 bg-background pl-11 text-base"
          />
        </div>

        {refills.length > 0 ? (
          <div className="flex flex-col gap-2 rounded-lg border bg-background p-3">
            <h2 className="flex items-center gap-2 text-sm font-semibold">
              <Droplet className="h-4 w-4" /> Refill
            </h2>
            <div className="grid grid-cols-3 gap-2">
              {refills.map((r) => (
                <Button
                  key={r.id}
                  variant="outline"
                  className="h-16 flex-col gap-0.5"
                  disabled={r.price === 0}
                  title={r.price === 0 ? 'Set a price on the Stock tab' : undefined}
                  onClick={() => add(r)}
                >
                  <span className="text-base font-semibold">{r.name.replace(/^refill\s*/i, '')}</span>
                  <span className="text-xs text-muted-foreground tabular-nums">
                    {r.price === 0 ? 'No price set' : formatCents(r.price)}
                  </span>
                </Button>
              ))}
            </div>
          </div>
        ) : null}

        <ul className="flex flex-col divide-y rounded-lg border bg-background">
          {results.map((p) => (
            <li key={p.id}>
              <button
                type="button"
                onClick={() => add(p)}
                disabled={(tracksStock(p) && p.stock === 0) || p.price === 0}
                className="flex w-full items-center justify-between gap-4 px-4 py-3 text-left hover:bg-accent disabled:opacity-50"
              >
                <span className="flex items-center gap-3">
                  <ItemPicture category={p.category} />
                  {fullLabel(p)}
                </span>
                <span className="whitespace-nowrap text-sm tabular-nums">
                  {formatCents(p.price)}
                  {tracksStock(p) ? ` · ${p.stock} left` : ''}
                </span>
              </button>
            </li>
          ))}
          {query.trim() && results.length === 0 ? (
            <li className="px-4 py-3 text-sm text-muted-foreground">No matching product.</li>
          ) : null}
          {!query.trim() ? (
            <li className="px-4 py-6 text-center text-sm text-muted-foreground">
              Scan an item. It goes straight onto the bill.
            </li>
          ) : null}
        </ul>

        {lastSale ? (
          <Button
            variant="outline"
            className="self-start"
            onClick={() => void print(lastSale.sale, lastSale.tendered)}
          >
            <Printer /> Reprint receipt #{lastSale.sale.id}
          </Button>
        ) : null}
      </section>

      <section className="flex flex-col gap-4 rounded-lg border bg-background p-4">
        <h2 className="font-display text-lg">Bill</h2>

        {cart.length === 0 ? (
          <p className="py-8 text-center text-sm text-muted-foreground">Empty.</p>
        ) : (
          <ul className="flex flex-col divide-y">
            {cart.map((l) => (
              <li key={l.product.id} className="flex items-center gap-2 py-2">
                <ItemPicture category={l.product.category} className="h-9 w-9" />
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium">
                    {fullLabel(l.product)}
                  </p>
                  <p className="text-xs text-muted-foreground tabular-nums">
                    {formatCents(l.product.price)} each
                  </p>
                </div>
                <Button
                  size="icon"
                  variant="ghost"
                  aria-label="One less"
                  onClick={() => setCart(setQuantity(cart, l.product.id, l.quantity - 1))}
                >
                  <Minus />
                </Button>
                <span className="w-6 text-center tabular-nums">{l.quantity}</span>
                <Button
                  size="icon"
                  variant="ghost"
                  aria-label="One more"
                  onClick={() => add(l.product)}
                >
                  <Plus />
                </Button>
                <span className="w-24 text-right text-sm tabular-nums">
                  {formatCents(l.product.price * l.quantity)}
                </span>
                <Button
                  size="icon"
                  variant="ghost"
                  aria-label="Remove"
                  onClick={() => setCart(setQuantity(cart, l.product.id, 0))}
                >
                  <Trash2 />
                </Button>
              </li>
            ))}
          </ul>
        )}

        <div className="flex flex-col gap-3 border-t pt-4">
          <div className="flex justify-between text-sm">
            <span>Subtotal</span>
            <span className="tabular-nums">{formatCents(subtotal)}</span>
          </div>
          {showDiscount ? (
            <label className="flex items-center justify-between gap-4 text-sm">
              Discount (Rs)
              <Input
                autoFocus
                value={discountRaw}
                onChange={(e) => setDiscountRaw(e.target.value)}
                inputMode="decimal"
                className={cn('w-32 text-right', discountBad && 'border-destructive')}
                aria-invalid={discountBad}
              />
            </label>
          ) : (
            <button
              type="button"
              onClick={() => setShowDiscount(true)}
              className="self-start text-sm text-muted-foreground underline-offset-4 hover:underline"
            >
              + Discount
            </button>
          )}
          <div className="flex items-baseline justify-between text-2xl font-semibold">
            <span className="font-display text-lg">Total</span>
            <span className="tabular-nums">{formatCents(Math.max(0, total))}</span>
          </div>

          <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label="Payment">
            {PAYMENTS.map((p) => (
              <Button
                key={p.value}
                role="radio"
                aria-checked={payment === p.value}
                variant={payment === p.value ? 'default' : 'outline'}
                onClick={() => setPayment(p.value)}
              >
                {p.label}
              </Button>
            ))}
          </div>

          {payment === 'cash' ? (
            <label className="flex items-center justify-between gap-4 text-sm">
              Cash received (Rs)
              <Input
                value={tenderedRaw}
                onChange={(e) => setTenderedRaw(e.target.value)}
                inputMode="decimal"
                className={cn('w-32 text-right', tenderedShort && 'border-destructive')}
                aria-invalid={tenderedShort}
              />
            </label>
          ) : null}
          {tendered !== null && !tenderedShort ? (
            <div className="flex justify-between text-lg font-medium">
              <span>Change</span>
              <span className="tabular-nums">{formatCents(tendered - total)}</span>
            </div>
          ) : null}

          <Button
            size="lg"
            className="charge h-16 font-display text-lg"
            disabled={saving || cart.length === 0 || discountBad || tenderedShort}
            onClick={() => void charge()}
          >
            Charge {formatCents(Math.max(0, total))} (F12)
          </Button>
        </div>
      </section>

      <ItemDialog
        target={newItem}
        brands={brands}
        onClose={() => setNewItem(null)}
        onSaved={(product) => {
          setNewItem(null)
          onSold()
          add(product)
        }}
      />
    </div>
  )
}
