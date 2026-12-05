import { formatCents } from '../../shared/currency'
import { DEVELOPER, SHOP } from '../../shared/shop'
import { lineTotalCents } from '../../shared/totals'
import type { DayClose, PaymentMethod, Sale, SaleReturn } from '../../shared/types'
import { escapeHtml } from '../reports/report-html'

/**
 * A sale as an 80mm thermal receipt. Pure, so it is tested under plain Node;
 * `receipt-print.ts` hands it to the printer.
 *
 * 80mm paper prints about 72mm wide. Monospace keeps the columns straight on every
 * thermal driver, and black-only text is all those printers draw well.
 */

const STYLES = `
  @page { size: 80mm auto; margin: 0; }
  * { box-sizing: border-box; }
  body { margin: 0; width: 72mm; padding: 2mm 0 6mm; font: 11px/1.35 "Courier New", monospace; color: #000; }
  .c { text-align: center; }
  .dev { font-size: 9px; margin-top: 6px; }
  .b { font-weight: bold; }
  .shop { font-size: 16px; font-weight: bold; letter-spacing: 1px; }
  hr { border: 0; border-top: 1px dashed #000; margin: 4px 0; }
  table { width: 100%; border-collapse: collapse; }
  td { vertical-align: top; padding: 1px 0; }
  .r { text-align: right; white-space: nowrap; }
  .total td { font-size: 14px; font-weight: bold; }
`

const PAYMENT_LABEL: Record<PaymentMethod, string> = { cash: 'Cash', online: 'Online' }

/** `tendered` is the cash handed over, in cents, when the till recorded it. */
export function buildReceiptHtml(sale: Sale, tendered: number | null = null): string {
  const lines = sale.lines
    .map(
      (l) => `
      <tr><td colspan="2">${escapeHtml(l.item_name)}</td></tr>
      <tr><td>&nbsp;&nbsp;${l.quantity} x ${escapeHtml(formatCents(l.price))}</td>
          <td class="r">${escapeHtml(formatCents(lineTotalCents(l.price, l.quantity)))}</td></tr>`
    )
    .join('')

  const row = (label: string, cents: number, cls = ''): string =>
    `<tr class="${cls}"><td>${label}</td><td class="r">${escapeHtml(formatCents(cents))}</td></tr>`

  const cash =
    sale.payment === 'cash' && tendered !== null && tendered >= sale.total
      ? row('Cash', tendered) + row('Change', tendered - sale.total)
      : ''

  return `<!doctype html><html><head><meta charset="utf-8"><style>${STYLES}</style></head><body>
    <div class="c shop">${escapeHtml(SHOP.name)}</div>
    <div class="c">${escapeHtml(SHOP.address)}</div>
    <div class="c">${escapeHtml(SHOP.phone)}</div>
    <hr>
    <table><tr><td>Receipt #${sale.id}</td><td class="r">${escapeHtml(sale.created_at)}</td></tr></table>
    <hr>
    <table>${lines}</table>
    <hr>
    <table>
      ${row('Subtotal', sale.subtotal)}
      ${sale.discount > 0 ? row('Discount', -sale.discount) : ''}
      ${row('TOTAL', sale.total, 'total')}
      <tr><td>Paid by</td><td class="r">${PAYMENT_LABEL[sale.payment]}</td></tr>
      ${cash}
    </table>
    <hr>
    <div class="c">${escapeHtml(SHOP.footer)}</div>
    <div class="c dev">Software by ${escapeHtml(DEVELOPER)}</div>
  </body></html>`
}

const page = (body: string): string =>
  `<!doctype html><html><head><meta charset="utf-8"><style>${STYLES}</style></head><body>${body}</body></html>`

const money = (label: string, cents: number, cls = ''): string =>
  `<tr class="${cls}"><td>${label}</td><td class="r">${escapeHtml(formatCents(cents))}</td></tr>`

const header = `<div class="c shop">${escapeHtml(SHOP.name)}</div><div class="c">${escapeHtml(SHOP.phone)}</div><hr>`

/** Slip for a return: what came back and what was refunded. */
export function buildRefundHtml(ret: SaleReturn): string {
  const lines = ret.lines
    .map((l) => `<tr><td colspan="2">${escapeHtml(l.item_name)}</td></tr><tr><td>&nbsp;&nbsp;${l.quantity} returned</td><td></td></tr>`)
    .join('')
  return page(`${header}
    <div class="c b">REFUND</div>
    <table><tr><td>Refund #${ret.id}</td><td class="r">${escapeHtml(ret.created_at)}</td></tr>
      <tr><td>For receipt #${ret.sale_id}</td><td></td></tr></table>
    <hr><table>${lines}</table><hr>
    <table>${money('REFUNDED', ret.amount, 'total')}
      <tr><td>Paid back by</td><td class="r">${PAYMENT_LABEL[ret.payment]}</td></tr></table>
    ${ret.reason ? `<hr><div>Reason: ${escapeHtml(ret.reason)}</div>` : ''}`)
}

/** End-of-day cash-up slip. */
export function buildDayCloseHtml(day: DayClose): string {
  const methods = Object.keys(PAYMENT_LABEL) as PaymentMethod[]
  const taken = methods.map((m) => money(PAYMENT_LABEL[m], day.takings[m])).join('')
  const refunded = methods
    .filter((m) => day.refunds[m] > 0)
    .map((m) => money(PAYMENT_LABEL[m], -day.refunds[m]))
    .join('')
  const net = methods.reduce((sum, m) => sum + day.takings[m] - day.refunds[m], 0)
  return page(`${header}
    <div class="c b">DAY CLOSE ${escapeHtml(day.date)}</div><hr>
    <table>
      <tr><td>Sales</td><td class="r">${day.sales}</td></tr>
      ${money('Gross', day.gross)}${money('Discounts', -day.discounts)}
    </table><hr>
    <div class="b">Taken</div><table>${taken}</table>
    ${refunded ? `<hr><div class="b">Refunded (${day.returns})</div><table>${refunded}</table>` : ''}
    <hr><table>${money('NET', net, 'total')}${money('Cash in drawer', day.cashExpected, 'b')}</table>`)
}
