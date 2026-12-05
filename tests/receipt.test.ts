import { describe, expect, it } from 'vitest'
import { buildDayCloseHtml, buildReceiptHtml, buildRefundHtml } from '../src/main/pos/receipt-html'
import type { Sale } from '../src/shared/types'

const sale: Sale = {
  id: 42,
  sale_date: '2026-12-05',
  created_at: '2026-12-05 18:30',
  subtotal: 700000,
  discount: 20000,
  total: 680000,
  payment: 'cash',
  note: null,
  lines: [{ id: 1, returned: 0, product_id: 1, item_name: 'Tokyo <Ice>', price: 350000, quantity: 2 }],
  refunded: 0
}

describe('buildReceiptHtml', () => {
  it('prints lines, discount, total and escapes names', () => {
    const html = buildReceiptHtml(sale)
    expect(html).toContain('Receipt #42')
    expect(html).toContain('Tokyo &lt;Ice&gt;')
    expect(html).toContain('2 x Rs 3,500.00')
    expect(html).toContain('-Rs 200.00')
    expect(html).toContain('Rs 6,800.00')
    expect(html).not.toContain('Change')
  })

  it('shows change only for cash that covers the total', () => {
    expect(buildReceiptHtml(sale, 700000)).toContain('Rs 200.00</td></tr>')
    expect(buildReceiptHtml(sale, 700000)).toContain('Change')
    expect(buildReceiptHtml(sale, 100)).not.toContain('Change')
    expect(buildReceiptHtml({ ...sale, payment: 'online' }, 700000)).not.toContain('Change')
    expect(buildReceiptHtml(sale, null)).toContain('Software by Qazi Absaar')
  })
})

describe('refund and day-close slips', () => {
  it('shows what was refunded and how', () => {
    const html = buildRefundHtml({
      id: 3, sale_id: 42, return_date: '2026-12-05', created_at: '2026-12-05 19:00',
      amount: 315000, payment: 'cash', reason: 'leaking',
      lines: [{ product_id: 1, item_name: 'Tokyo Mango', price: 350000, quantity: 1 }]
    })
    expect(html).toContain('REFUND')
    expect(html).toContain('For receipt #42')
    expect(html).toContain('Rs 3,150.00')
    expect(html).toContain('Reason: leaking')
  })

  it('totals the day net of refunds', () => {
    const html = buildDayCloseHtml({
      date: '2026-12-05', sales: 2, gross: 1500000, discounts: 115000, returns: 1,
      takings: { cash: 1035000, online: 350000 },
      refunds: { cash: 315000, online: 0 },
      cashExpected: 720000
    })
    expect(html).toContain('DAY CLOSE 2026-12-05')
    expect(html).toContain('Rs 10,700.00') // net: 13,850 taken - 3,150 refunded
    expect(html).toContain('Rs 7,200.00')
  })
})
