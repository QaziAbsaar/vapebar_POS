import * as React from 'react'
import { PackagePlus, Pencil, Plus, ScanBarcode, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { CATEGORIES, CATEGORY_LABEL, tracksStock, type Brand, type Category, type Product } from '../../../shared/types'
import { ItemDialog, ReceiveDialog, type ItemTarget } from '@/components/ItemDialogs'
import { ItemPicture } from '@/components/ItemPicture'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { api } from '@/lib/api'
import { fullLabel, searchProducts } from '@/lib/cart'
import { formatCents } from '@/lib/format'
import { useScanner } from '@/lib/scanner'
import { cn } from '@/lib/utils'

interface ProductsProps {
  products: Product[]
  brands: Brand[]
  onChanged(): void
}

/**
 * Stock screen. Scan any box: a new barcode opens "New item", a known one asks how many
 * arrived. No clicking into a field first.
 */
export function Products({ products, brands, onChanged }: ProductsProps): JSX.Element {
  const [item, setItem] = React.useState<ItemTarget | null>(null)
  const [receiving, setReceiving] = React.useState<Product | null>(null)
  const [filter, setFilter] = React.useState('')
  const [kind, setKind] = React.useState<Category | 'all'>('all')
  const [confirmRemove, setConfirmRemove] = React.useState<number | null>(null)

  useScanner((code) => {
    const known = products.find((p) => p.barcode === code)
    if (known) setReceiving(known)
    else setItem({ barcode: code })
  }, item === null && receiving === null)

  const searched = filter.trim() ? searchProducts(products, filter) : products
  const shown = kind === 'all' ? searched : searched.filter((p) => p.category === kind)
  // Only types the shop actually has get a filter button.
  const kinds = CATEGORIES.filter((c) => products.some((p) => p.category === c))

  async function remove(p: Product): Promise<void> {
    if (confirmRemove !== p.id) return setConfirmRemove(p.id)
    setConfirmRemove(null)
    try {
      await api.archiveProduct(p.id)
      toast.success(`Removed ${fullLabel(p)}`)
      onChanged()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-4 rounded-lg border-2 border-dashed border-brand/40 bg-background p-5">
        <ScanBarcode className="h-10 w-10 text-brand" />
        <div className="flex-1">
          <p className="text-lg font-semibold">Scan a box to add it</p>
          <p className="text-sm text-muted-foreground">
            New item? You will be asked its name and price. Already have it? You will be asked how many arrived.
          </p>
        </div>
        <Button variant="outline" onClick={() => setItem({ barcode: null })}>
          <Plus /> Item without barcode
        </Button>
      </div>

      <section className="flex flex-col gap-3 rounded-lg border bg-background p-4">
        <div className="flex items-center justify-between gap-4">
          <div className="flex flex-wrap items-center gap-2" role="radiogroup" aria-label="Show">
            {(['all', ...kinds] as const).map((k) => {
              const count = k === 'all' ? products.length : products.filter((p) => p.category === k).length
              return (
                <button
                  key={k}
                  type="button"
                  role="radio"
                  aria-checked={kind === k}
                  onClick={() => setKind(k)}
                  className={cn(
                    'rounded-full px-4 py-1.5 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                    kind === k ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-accent hover:text-foreground'
                  )}
                >
                  {k === 'all' ? 'All' : CATEGORY_LABEL[k]} {count}
                </button>
              )
            })}
          </div>
          <Input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Find an item…" className="max-w-xs" />
        </div>
        <table className="w-full text-sm">
          <thead className="border-b text-left text-muted-foreground">
            <tr>
              <th className="py-2 pr-3 font-medium">Item</th>
              <th className="py-2 pr-3 font-medium">Type</th>
              <th className="py-2 pr-3 text-right font-medium">Price</th>
              <th className="py-2 pr-3 text-right font-medium">In stock</th>
              <th />
            </tr>
          </thead>
          <tbody className="divide-y">
            {shown.map((p) => (
              <tr key={p.id} className={tracksStock(p) && p.stock <= 2 ? 'bg-destructive/5' : undefined}>
                <td className="py-2 pr-3">
                  <span className="flex items-center gap-3">
                    <ItemPicture category={p.category} />
                    {fullLabel(p)}
                  </span>
                </td>
                <td className="py-2 pr-3 text-muted-foreground">{CATEGORY_LABEL[p.category]}</td>
                <td className={`py-2 pr-3 text-right tabular-nums ${p.price === 0 ? 'font-medium text-destructive' : ''}`}>
                  {p.price === 0 ? 'Set price' : formatCents(p.price)}
                </td>
                <td className="py-2 pr-3 text-right tabular-nums">{tracksStock(p) ? p.stock : '—'}</td>
                <td className="py-2">
                  <div className="flex justify-end gap-1">
                    {tracksStock(p) ? (
                      <Button size="sm" variant="ghost" onClick={() => setReceiving(p)}>
                        <PackagePlus /> Add stock
                      </Button>
                    ) : null}
                    <Button size="sm" variant="ghost" onClick={() => setItem({ product: p })}>
                      <Pencil /> Edit
                    </Button>
                    <Button
                      size="sm"
                      variant={confirmRemove === p.id ? 'destructive' : 'ghost'}
                      onClick={() => void remove(p)}
                      onBlur={() => setConfirmRemove(null)}
                      aria-label={`Remove ${fullLabel(p)}`}
                    >
                      <Trash2 />
                      {confirmRemove === p.id ? 'Sure?' : null}
                    </Button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {shown.length === 0 ? (
          <p className="py-6 text-center text-sm text-muted-foreground">No items yet. Scan a box to start.</p>
        ) : null}
      </section>

      <ItemDialog
        target={item}
        brands={brands}
        onClose={() => setItem(null)}
        onSaved={() => {
          setItem(null)
          onChanged()
        }}
      />
      <ReceiveDialog
        product={receiving}
        onClose={() => setReceiving(null)}
        onSaved={() => {
          setReceiving(null)
          onChanged()
        }}
      />
    </div>
  )
}
