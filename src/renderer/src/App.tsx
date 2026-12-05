import * as React from 'react'
import { DEVELOPER } from '../../shared/shop'
import { Toaster, toast } from 'sonner'
import type { Brand, Product } from '../../shared/types'
import { BackupCard } from '@/components/BackupCard'
import { PrinterCard } from '@/components/PrinterCard'
import { Products } from '@/components/Products'
import { Sales } from '@/components/Sales'
import { ReportButton } from '@/components/ReportButton'
import { Till } from '@/components/Till'
import { api } from '@/lib/api'

type Tab = 'till' | 'sales' | 'products' | 'settings'

const TABS: { value: Tab; label: string }[] = [
  { value: 'till', label: 'Till' },
  { value: 'sales', label: 'Sales & returns' },
  { value: 'products', label: 'Stock' },
  { value: 'settings', label: 'Settings' }
]

export default function App(): JSX.Element {
  const [tab, setTab] = React.useState<Tab>('till')
  const [products, setProducts] = React.useState<Product[]>([])
  const [brands, setBrands] = React.useState<Brand[]>([])

  const reload = React.useCallback(async (): Promise<void> => {
    try {
      const [p, b] = await Promise.all([api.listProducts(), api.listBrands()])
      setProducts(p)
      setBrands(b)
    } catch (error) {
      toast.error('Could not load products', {
        description: error instanceof Error ? error.message : String(error)
      })
    }
  }, [])

  React.useEffect(() => {
    void reload()
  }, [reload])

  return (
    <div className="min-h-full bg-muted">
      <header className="jali flex items-center justify-between gap-6 border-b border-brand/50 px-6 py-5">
        <h1 className="vapor font-display text-3xl font-semibold tracking-tight">Vapebar</h1>

        <nav className="flex gap-1 rounded-full bg-background/80 p-1" aria-label="Sections">
          {TABS.map((t) => (
            <button
              key={t.value}
              type="button"
              aria-current={tab === t.value ? 'page' : undefined}
              onClick={() => setTab(t.value)}
              className={
                'rounded-full px-5 py-2 font-display text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ' +
                (tab === t.value
                  ? 'bg-primary text-primary-foreground'
                  : 'text-muted-foreground hover:text-foreground')
              }
            >
              {t.label}
            </button>
          ))}
        </nav>

        <ReportButton disabled={false} />
      </header>

      <main className="flex flex-col gap-6 p-6">
        {tab === 'till' ? <Till products={products} brands={brands} onSold={() => void reload()} /> : null}
        {tab === 'products' ? (
          <Products products={products} brands={brands} onChanged={() => void reload()} />
        ) : null}
        {tab === 'sales' ? <Sales onChanged={() => void reload()} /> : null}
        {tab === 'settings' ? (
          <div className="flex flex-col gap-6">
            <PrinterCard />
            <BackupCard />
            <p className="text-center text-sm text-muted-foreground">
              Vapebar POS · Developed by <span className="font-medium text-foreground">{DEVELOPER}</span>
            </p>
          </div>
        ) : null}
      </main>
      <Toaster richColors theme="dark" position="bottom-center" />
    </div>
  )
}
