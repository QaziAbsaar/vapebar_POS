import * as React from 'react'
import { toast } from 'sonner'
import { CATEGORIES, CATEGORY_LABEL, tracksStock, type Brand, type Category, type Product } from '../../../shared/types'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { HIDDEN_BRANDS, brandsForKind } from '../../../shared/brands'
import { api } from '@/lib/api'
import { fullLabel } from '@/lib/cart'
import { centsToInputValue, formatCents, parsePriceToCents } from '@/lib/format'
import { useScanner } from '@/lib/scanner'
import { cn } from '@/lib/utils'

/** What the item dialog is doing: adding a new item (maybe from a scan), or editing one. */
export type ItemTarget = { barcode: string | null } | { product: Product }

const label = 'flex flex-col gap-1.5 text-sm font-medium'

/** Types offered when adding; refills are a fixed set and not added from here. */
const KINDS = CATEGORIES.filter((c) => c !== 'refill')

/** The type picked last, so a delivery of one kind only needs choosing once. */
let lastKind: Category = 'disposable'

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** Brand names for the dropdown: makers of this type first, then the rest A to Z. */
function brandOptions(brands: Brand[], kind: Category): string[] {
  const all = brands.map((b) => b.name).filter((n) => !HIDDEN_BRANDS.includes(n))
  const first = brandsForKind(kind).filter((n) => all.includes(n))
  return [...first, ...all.filter((n) => !first.includes(n)).sort((a, b) => a.localeCompare(b))]
}

/** Finds a brand by name, creating it when new. Blank means "Other". */
async function brandId(name: string, brands: Brand[]): Promise<number> {
  const clean = name.trim() || 'Other'
  const found = brands.find((b) => b.name.toLowerCase() === clean.toLowerCase())
  return found ? found.id : (await api.createBrand(clean)).id
}

/**
 * Add or edit an item with just the fields a shop needs: name, brand, price, how many
 * are in stock, and the barcode. Scanning while it is open fills the barcode.
 */
export function ItemDialog({
  target,
  brands,
  onClose,
  onSaved
}: {
  target: ItemTarget | null
  brands: Brand[]
  onClose(): void
  onSaved(product: Product): void
}): JSX.Element {
  const editing = target && 'product' in target ? target.product : null
  const [name, setName] = React.useState('')
  const [brand, setBrand] = React.useState('')
  const [price, setPrice] = React.useState('')
  const [stock, setStock] = React.useState('')
  const [barcode, setBarcode] = React.useState('')
  const [kind, setKind] = React.useState<Category>(lastKind)
  const [saving, setSaving] = React.useState(false)

  React.useEffect(() => {
    if (!target) return
    const p = 'product' in target ? target.product : null
    setName(p ? [p.name, p.flavor, p.strength].filter(Boolean).join(' ') : '')
    setBrand(p?.brand ?? '')
    setPrice(p && p.price > 0 ? centsToInputValue(p.price) : '')
    setStock(p ? String(p.stock) : '1')
    setBarcode(p ? (p.barcode ?? '') : 'barcode' in target ? (target.barcode ?? '') : '')
    setKind(p ? p.category : lastKind)
  }, [target])

  useScanner(setBarcode, target !== null)

  const refill = editing !== null && !tracksStock(editing)

  async function save(event: React.FormEvent): Promise<void> {
    event.preventDefault()
    setSaving(true)
    try {
      const count = refill ? 0 : Number(stock.trim() || '0')
      if (!Number.isInteger(count) || count < 0) throw new Error('Quantity must be a whole number.')
      const input = {
        brand_id: await brandId(brand, brands),
        category: kind,
        name,
        flavor: null,
        strength: null,
        puffs: editing?.puffs ?? null,
        volume_ml: editing?.volume_ml ?? null,
        barcode,
        cost: editing?.cost ?? 0,
        price: parsePriceToCents(price),
        stock: count
      }
      if (!refill) lastKind = kind
      const saved = editing ? await api.updateProduct(editing.id, input) : await api.createProduct(input)
      toast.success(editing ? 'Saved' : `Added ${fullLabel(saved)}`)
      onSaved(saved)
    } catch (error) {
      toast.error(message(error).replace(/UNIQUE constraint failed: products.barcode/, 'Another item already has this barcode.'))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog open={target !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <form onSubmit={(e) => void save(e)} className="flex flex-col gap-4">
          <DialogHeader>
            <DialogTitle>{editing ? 'Edit item' : 'New item'}</DialogTitle>
            <DialogDescription>
              {editing ? 'Change what you need and press Save.' : 'Pick the type, fill in name and price, press Save.'}
            </DialogDescription>
          </DialogHeader>

          {refill ? null : (
            <div className={label} role="radiogroup" aria-label="Type">
              Type
              <div className="flex flex-wrap gap-2">
                {KINDS.map((k) => (
                  <button
                    key={k}
                    type="button"
                    role="radio"
                    aria-checked={kind === k}
                    onClick={() => setKind(k)}
                    className={cn(
                      'rounded-full border px-4 py-1.5 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                      kind === k
                        ? 'border-primary bg-primary text-primary-foreground'
                        : 'border-input text-muted-foreground hover:text-foreground'
                    )}
                  >
                    {CATEGORY_LABEL[k]}
                  </button>
                ))}
              </div>
            </div>
          )}
          <label className={label}>
            Name
            <Input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Super Cool 6000 Mango Ice" />
          </label>
          <div className="grid grid-cols-2 gap-3">
            <label className={label}>
              Price (Rs)
              <Input value={price} onChange={(e) => setPrice(e.target.value)} inputMode="decimal" placeholder="3500" />
            </label>
            {refill ? null : (
              <label className={label}>
                {editing ? 'In stock' : 'How many you have'}
                <Input value={stock} onChange={(e) => setStock(e.target.value)} inputMode="numeric" />
              </label>
            )}
          </div>
          <label className={label}>
            <span>
              Brand <span className="text-xs font-normal text-muted-foreground">(optional)</span>
            </span>
            <Input value={brand} onChange={(e) => setBrand(e.target.value)} list="brand-names" placeholder="Tokyo, OXBAR…" />
            <datalist id="brand-names">
              {brandOptions(brands, kind).map((name) => (
                <option key={name} value={name} />
              ))}
            </datalist>
          </label>
          {refill ? null : (
            <label className={label}>
              Barcode
              <Input value={barcode} onChange={(e) => setBarcode(e.target.value)} placeholder="Scan the box now" />
            </label>
          )}

          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" size="lg" disabled={saving}>
              Save
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

/** "How many arrived?" for an item that was just scanned on the Stock tab. */
export function ReceiveDialog({
  product,
  onClose,
  onSaved
}: {
  product: Product | null
  onClose(): void
  onSaved(): void
}): JSX.Element {
  const [count, setCount] = React.useState('')

  React.useEffect(() => setCount(product ? '1' : ''), [product])

  // Scanning the same box again counts one more; scanning another box is ignored here.
  useScanner((code) => {
    if (code === product?.barcode) setCount((c) => String((Number(c) || 0) + 1))
    else toast.warning('That is a different item. Save this one first.')
  }, product !== null)

  async function save(event: React.FormEvent): Promise<void> {
    event.preventDefault()
    if (!product) return
    const n = Number(count.trim())
    if (!Number.isInteger(n) || n === 0) {
      toast.error('Type how many arrived, e.g. 10')
      return
    }
    try {
      const p = await api.adjustStock(product.id, n)
      toast.success(`${fullLabel(p)}: now ${p.stock} in stock`)
      onSaved()
    } catch (error) {
      toast.error(message(error))
    }
  }

  return (
    <Dialog open={product !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        {product ? (
          <form onSubmit={(e) => void save(e)} className="flex flex-col gap-4">
            <DialogHeader>
              <DialogTitle>{fullLabel(product)}</DialogTitle>
              <DialogDescription>
                {formatCents(product.price)} · {product.stock} in stock now
              </DialogDescription>
            </DialogHeader>
            <label className={label}>
              How many arrived? <span className="text-xs font-normal text-muted-foreground">(or scan each box)</span>
              <Input autoFocus onFocus={(e) => e.target.select()} value={count} onChange={(e) => setCount(e.target.value)} inputMode="numeric" className="h-12 text-lg" />
            </label>
            <DialogFooter>
              <Button type="button" variant="ghost" onClick={onClose}>
                Cancel
              </Button>
              <Button type="submit" size="lg">
                Add to stock
              </Button>
            </DialogFooter>
          </form>
        ) : null}
      </DialogContent>
    </Dialog>
  )
}
