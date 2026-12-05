import { describe, expect, it } from 'vitest'
import { buildReportHtml, escapeHtml } from '../src/main/reports/report-html'
import type { ReportLine } from '../src/shared/types'

type Item = ReportLine & { id: number } & Record<string, unknown>

const NOW = new Date(2026, 8, 16, 14, 12, 0)
const RANGE = { from: '2026-06-05', to: '2026-09-15' }

function makeItem(overrides: Partial<Item> & Pick<Item, 'id' | 'item_name'>): Item {
  return {
    price: 100,
    quantity: 1,
    date_added: '2026-06-05',
    bill_image_path: null,
    created_at: '2026-06-05 12:00:00',
    ...overrides
  }
}

/** Drills: 2 × Rs 14,500.00. Hammer: 3 × Rs 1,250.50. */
const ITEMS: Item[] = [
  makeItem({ id: 1, item_name: 'Cordless Drill', price: 1_450_000, quantity: 2 }),
  makeItem({ id: 2, item_name: 'Claw Hammer', price: 125_050, quantity: 3, date_added: '2026-09-15' })
]

/** Strips tags so assertions can look at the visible text without markup in the way. */
function textOf(html: string): string {
  return html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim()
}

describe('escapeHtml', () => {
  it('neutralises markup in a user-supplied name', () => {
    expect(escapeHtml('<script>alert(1)</script>')).toBe('&lt;script&gt;alert(1)&lt;/script&gt;')
  })

  it('escapes ampersands and quotes', () => {
    expect(escapeHtml('Drill & Bits "Pro"')).toBe('Drill &amp; Bits &quot;Pro&quot;')
  })
})

describe('buildReportHtml', () => {
  it('names the range in the heading', () => {
    const text = textOf(buildReportHtml(ITEMS, RANGE, NOW))
    expect(text).toContain('Vapebar')
    expect(text).toContain('05 Jun 2026 to 15 Sep 2026')
  })

  it('writes one row per item', () => {
    const html = buildReportHtml(ITEMS, RANGE, NOW)
    // Header, two data rows, and the total row.
    expect(html.match(/<tr>/g)?.length).toBe(4)
    expect(textOf(html)).toContain('Cordless Drill')
    expect(textOf(html)).toContain('Claw Hammer')
  })

  it('shows quantity, unit price, and the multiplied total for each row', () => {
    const text = textOf(buildReportHtml(ITEMS, RANGE, NOW))

    // 2 × Rs 14,500.00 = Rs 29,000.00
    expect(text).toContain('Rs 14,500.00')
    expect(text).toContain('Rs 29,000.00')
    // 3 × Rs 1,250.50 = Rs 3,751.50
    expect(text).toContain('Rs 1,250.50')
    expect(text).toContain('Rs 3,751.50')
  })

  it('totals the units and the multiplied amounts', () => {
    const text = textOf(buildReportHtml(ITEMS, RANGE, NOW))

    // 5 units; 29,000.00 + 3,751.50 = 32,751.50
    expect(text).toContain('TOTAL')
    expect(text).toContain('Rs 32,751.50')
    expect(text).toMatch(/TOTAL 5/)
  })

  it('counts rows and units in the header block', () => {
    const text = textOf(buildReportHtml(ITEMS, RANGE, NOW))
    expect(text).toContain('2 rows')
    expect(text).toContain('5 units')
  })

  it('stamps when it was generated, in an unambiguous form', () => {
    const text = textOf(buildReportHtml(ITEMS, RANGE, NOW))
    expect(text).toContain('generated 16 Sep 2026 at 2:12 pm')
  })

  it('explains that a total is the unit price multiplied', () => {
    expect(textOf(buildReportHtml(ITEMS, RANGE, NOW))).toMatch(/unit price × quantity/i)
  })

  it('escapes an item name that contains markup', () => {
    const hostile = [makeItem({ id: 1, item_name: '<script>alert(1)</script>' })]
    const html = buildReportHtml(hostile, RANGE, NOW)

    expect(html).not.toContain('<script>alert(1)</script>')
    expect(textOf(html)).toContain('alert(1)')
  })

  it('still produces a document for a range with nothing in it', () => {
    const html = buildReportHtml([], RANGE, NOW)
    const text = textOf(html)

    expect(text).toContain('No items were recorded')
    expect(text).toContain('5 Jun 2026 to 15 Sep 2026')
    expect(html).not.toContain('<table>')
  })

  it('is self-contained, so it renders with no network', () => {
    const html = buildReportHtml(ITEMS, RANGE, NOW)

    expect(html).not.toMatch(/<link|<img|src=|https?:\/\//)
    expect(html).toContain('<style>')
  })
})
