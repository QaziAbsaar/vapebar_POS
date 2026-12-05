/**
 * Renders an sales report as a standalone HTML document.
 *
 * Kept pure — it imports nothing from `electron` and touches no filesystem — so
 * the report's content and arithmetic can be unit tested under plain Node. The
 * Electron side of the PDF lives in `report-pdf.ts`, which does nothing but hand
 * this markup to Chromium and write out the bytes.
 *
 * The document is self-contained: no external stylesheet, font, or image. It has
 * to render identically on a machine that has never been online.
 */

import { formatCents } from '../../shared/currency'
import { formatDisplayDate, formatStamp } from '../../shared/dates'
import { describeRange, type DateRange } from '../../shared/report'
import { grandTotalCents, lineTotalCents, totalUnits } from '../../shared/totals'
import type { ReportLine } from '../../shared/types'

/**
 * Escapes text for HTML.
 *
 * Item names are typed by the user, so a name containing `<` or `&` would
 * otherwise corrupt the document rather than appear in it.
 */
export function escapeHtml(value: string): string {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

const STYLES = `
  * { box-sizing: border-box; }
  body {
    margin: 0;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
    color: #18181b;
    font-size: 11pt;
    line-height: 1.45;
  }
  header { border-bottom: 2px solid #18181b; padding-bottom: 10px; margin-bottom: 18px; }
  h1 { margin: 0 0 4px; font-size: 18pt; letter-spacing: -0.01em; }
  .range { margin: 0; font-size: 12pt; font-weight: 600; }
  .meta { margin: 2px 0 0; font-size: 9pt; color: #52525b; }
  table { width: 100%; border-collapse: collapse; }
  thead th {
    text-align: left;
    font-size: 9pt;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    color: #52525b;
    border-bottom: 1px solid #a1a1aa;
    padding: 6px 8px;
  }
  tbody td { padding: 6px 8px; border-bottom: 1px solid #e4e4e7; }
  .num { text-align: right; font-variant-numeric: tabular-nums; }
  .qty { text-align: right; font-variant-numeric: tabular-nums; }
  tfoot td {
    padding: 8px;
    border-top: 2px solid #18181b;
    font-weight: 700;
  }
  .empty { padding: 24px 8px; color: #52525b; font-style: italic; }
  .footnote { margin-top: 18px; font-size: 9pt; color: #52525b; }
`

function tableRows(items: ReportLine[]): string {
  return items
    .map(
      (item) => `
        <tr>
          <td>${escapeHtml(formatDisplayDate(item.date_added))}</td>
          <td>${escapeHtml(item.item_name)}</td>
          <td class="qty">${item.quantity}</td>
          <td class="num">${escapeHtml(formatCents(item.price))}</td>
          <td class="num">${escapeHtml(formatCents(lineTotalCents(item.price, item.quantity)))}</td>
        </tr>`
    )
    .join('')
}

/**
 * Builds the report document.
 *
 * `items` is expected to be already filtered to the range; this only lays it out.
 * An empty range still produces a document, with a line saying so — a report that
 * shows nothing is a legitimate answer, not an error.
 */
export function buildReportHtml(items: ReportLine[], range: DateRange, now: Date): string {
  const units = totalUnits(items)
  const total = grandTotalCents(items)

  const body =
    items.length === 0
      ? `<p class="empty">No items were recorded between ${escapeHtml(
          describeRange(range)
        )}.</p>`
      : `<table>
      <thead>
        <tr>
          <th>Date</th>
          <th>Item</th>
          <th class="qty">Qty</th>
          <th class="num">Unit price</th>
          <th class="num">Total</th>
        </tr>
      </thead>
      <tbody>${tableRows(items)}</tbody>
      <tfoot>
        <tr>
          <td colspan="2">TOTAL</td>
          <td class="qty">${units}</td>
          <td class="num"></td>
          <td class="num">${escapeHtml(formatCents(total))}</td>
        </tr>
      </tfoot>
    </table>`

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>Vapebar report ${escapeHtml(describeRange(range))}</title>
    <style>${STYLES}</style>
  </head>
  <body>
    <header>
      <h1>Vapebar — sales report</h1>
      <p class="range">${escapeHtml(describeRange(range))}</p>
      <p class="meta">
        ${items.length} ${items.length === 1 ? 'row' : 'rows'} ·
        ${units} ${units === 1 ? 'unit' : 'units'} ·
        generated ${escapeHtml(formatStamp(now))}
      </p>
    </header>
    ${body}
    <p class="footnote">Unit price is the price of a single item; Total is unit price × quantity.</p>
  </body>
</html>
`
}
