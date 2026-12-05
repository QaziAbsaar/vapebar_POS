import { describe, expect, it } from 'vitest'
import { openLedger } from '../src/main/core/connection'
import { openPosStore } from '../src/main/pos/store'
import type { ProductInput } from '../src/shared/types'

function store() {
  return openPosStore(openLedger(':memory:'))
}

function tokyo(brand_id: number, overrides: Partial<ProductInput> = {}): ProductInput {
  return {
    brand_id,
    category: 'disposable',
    name: 'Tokyo Super Cool 6000',
    flavor: 'Mango Ice',
    strength: '5%',
    puffs: 6000,
    volume_ml: null,
    barcode: null,
    cost: 250000,
    price: 350000,
    stock: 10,
    ...overrides
  }
}

describe('pos store', () => {
  it('seeds the shop brands once', () => {
    const s = store()
    const names = s.listBrands().map((b) => b.name)
    for (const n of ['Tokyo', 'OXBAR', 'Refill', 'Vaporesso', 'Voopoo', 'Uwell']) expect(names).toContain(n)
    s.createBrand('tokyo')
    expect(s.listBrands()).toHaveLength(names.length)
  })

  it('sells at the stored price, decrements stock and totals with discount', () => {
    const s = store()
    const brand = s.listBrands().find((b) => b.name === 'Tokyo')!
    const p = s.createProduct(tokyo(brand.id))

    const sale = s.createSale(
      { lines: [{ product_id: p.id, quantity: 3 }], discount: 50000, payment: 'cash', note: null },
      new Date(2026, 11, 5)
    )

    expect(sale.subtotal).toBe(1050000)
    expect(sale.total).toBe(1000000)
    expect(sale.lines[0]!.item_name).toBe('Tokyo Super Cool 6000 — Mango Ice 5%')
    expect(s.getProduct(p.id)!.stock).toBe(7)
    expect(s.reportLines({ from: '2026-12-05', to: '2026-12-05' })).toEqual([
      { date_added: '2026-12-05', item_name: sale.lines[0]!.item_name, price: 350000, quantity: 3 }
    ])
  })

  it('refuses to oversell and rolls the whole sale back', () => {
    const s = store()
    const brand = s.listBrands()[0]!
    const a = s.createProduct(tokyo(brand.id, { stock: 5 }))
    const b = s.createProduct(tokyo(brand.id, { flavor: 'Grape', stock: 1 }))

    expect(() =>
      s.createSale({
        lines: [{ product_id: a.id, quantity: 2 }, { product_id: b.id, quantity: 2 }],
        discount: 0,
        payment: 'cash',
        note: null
      })
    ).toThrow(/Only 1 left/)
    expect(s.getProduct(a.id)!.stock).toBe(5)
    expect(s.listSales({ from: '2000-01-01', to: '2999-01-01' })).toHaveLength(0)
  })

  it('refuses a discount bigger than the bill', () => {
    const s = store()
    const p = s.createProduct(tokyo(s.listBrands()[0]!.id))
    expect(() =>
      s.createSale({ lines: [{ product_id: p.id, quantity: 1 }], discount: 999999, payment: 'online', note: null })
    ).toThrow(/Discount/)
  })

  it('never lets stock go negative on adjustment', () => {
    const s = store()
    const p = s.createProduct(tokyo(s.listBrands()[0]!.id, { stock: 2 }))
    expect(s.adjustStock(p.id, 10).stock).toBe(12)
    expect(() => s.adjustStock(p.id, -13)).toThrow(/below zero/)
  })
  it('seeds refill sizes and sells them without stock, once priced', () => {
    const s = store()
    const refills = s.listProducts().filter((p) => p.category === 'refill')
    expect(refills.map((p) => p.name)).toEqual(['Refill 2.5ml', 'Refill 3ml', 'Refill 5ml'])

    const threeMl = refills[1]!
    const sell = () =>
      s.createSale({ lines: [{ product_id: threeMl.id, quantity: 4 }], discount: 0, payment: 'cash', note: null })
    expect(sell).toThrow(/Set a price/)

    s.updateProduct(threeMl.id, { ...threeMl, price: 50000 })
    const sale = sell()
    expect(sale.total).toBe(200000)
    expect(sale.lines[0]!.item_name).toBe('Refill 3ml')
    expect(s.getProduct(threeMl.id)!.stock).toBe(0)
    expect(() => s.adjustStock(threeMl.id, 5)).toThrow(/no stock/)
  })
  describe('returns and day close', () => {
    function shop() {
      const s = store()
      const brand = s.listBrands().find((b) => b.name === 'Tokyo')!
      const a = s.createProduct(tokyo(brand.id, { stock: 10 }))
      const b = s.createProduct(tokyo(brand.id, { flavor: 'Grape', price: 100000, stock: 10 }))
      // 3 x 3,500 + 1 x 1,000 = 11,500, less 1,150 discount = 10,350 paid
      const sale = s.createSale(
        { lines: [{ product_id: a.id, quantity: 3 }, { product_id: b.id, quantity: 1 }], discount: 115000, payment: 'cash', note: null },
        new Date(2026, 11, 5, 18)
      )
      return { s, a, b, sale }
    }

    it('refunds a share of the discount and restocks', () => {
      const { s, a, sale } = shop()
      const line = sale.lines.find((l) => l.product_id === a.id)!
      const ret = s.createReturn({ sale_id: sale.id, lines: [{ id: line.id, quantity: 1 }], reason: 'faulty' }, new Date(2026, 11, 5, 19))
      expect(ret.amount).toBe(315000) // 3,500 less its 10% share of the discount
      expect(ret.payment).toBe('cash')
      expect(s.getProduct(a.id)!.stock).toBe(8)
      const after = s.getSale(sale.id)!
      expect(after.refunded).toBe(315000)
      expect(after.lines.find((l) => l.id === line.id)!.returned).toBe(1)
    })

    it('returning everything refunds exactly what was paid', () => {
      const { s, sale } = shop()
      s.createReturn({ sale_id: sale.id, lines: [{ id: sale.lines[0]!.id, quantity: 1 }], reason: null })
      const rest = s.getSale(sale.id)!.lines.map((l) => ({ id: l.id, quantity: l.quantity - l.returned }))
      s.createReturn({ sale_id: sale.id, lines: rest, reason: null })
      expect(s.getSale(sale.id)!.refunded).toBe(sale.total)
    })

    it('refuses to return more than is left', () => {
      const { s, sale } = shop()
      const line = sale.lines[0]!
      expect(() => s.createReturn({ sale_id: sale.id, lines: [{ id: line.id, quantity: 4 }], reason: null })).toThrow(/Only 3/)
      expect(() => s.createReturn({ sale_id: 999, lines: [{ id: line.id, quantity: 1 }], reason: null })).toThrow(/No sale/)
    })

    it('closes the day by payment method, net of refunds', () => {
      const { s, a, sale } = shop()
      s.createSale({ lines: [{ product_id: a.id, quantity: 1 }], discount: 0, payment: 'online', note: null }, new Date(2026, 11, 5, 20))
      s.createReturn({ sale_id: sale.id, lines: [{ id: sale.lines[0]!.id, quantity: 1 }], reason: null }, new Date(2026, 11, 5, 21))
      const day = s.dayClose('2026-12-05')
      expect(day.sales).toBe(2)
      expect(day.gross).toBe(1500000)
      expect(day.discounts).toBe(115000)
      expect(day.takings).toEqual({ cash: 1035000, online: 350000 })
      expect(day.refunds.cash).toBe(315000)
      expect(day.cashExpected).toBe(720000)
      const report = s.reportLines({ from: '2026-12-05', to: '2026-12-05' })
      expect(report.filter((l) => l.quantity < 0)).toHaveLength(1)
      expect(report.find((l) => l.quantity < 0)!.item_name).toMatch(/^Return: /)
    })
  })
  it('renames earlier item types to the shop words on open', () => {
    const ledger = openLedger(':memory:')
    const s = openPosStore(ledger)
    const p = s.createProduct(tokyo(s.listBrands()[0]!.id))
    ledger.raw.prepare("UPDATE products SET category = 'pod-kit' WHERE id = ?").run(p.id)
    expect(openPosStore(ledger).getProduct(p.id)!.category).toBe('device')
  })
})
