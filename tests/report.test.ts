import { describe, expect, it } from 'vitest'
import {
  describeRange,
  filterItemsByRange,
  rangeLabel,
  reportFileName,
  validateDateRange
} from '../src/shared/report'

describe('validateDateRange', () => {
  it('accepts a well-formed range', () => {
    expect(validateDateRange({ from: '2026-06-05', to: '2026-09-15' })).toEqual({
      from: '2026-06-05',
      to: '2026-09-15'
    })
  })

  it('accepts a single-day range', () => {
    expect(validateDateRange({ from: '2026-06-05', to: '2026-06-05' }).from).toBe('2026-06-05')
  })

  it('rejects a missing or malformed start date', () => {
    expect(() => validateDateRange({ from: '', to: '2026-09-15' })).toThrow(/start date/i)
    expect(() => validateDateRange({ from: '5 June', to: '2026-09-15' })).toThrow(/start date/i)
  })

  it('rejects a missing or malformed end date', () => {
    expect(() => validateDateRange({ from: '2026-06-05', to: '' })).toThrow(/end date/i)
    expect(() => validateDateRange({ from: '2026-06-05', to: '2026-13-01' })).toThrow(/end date/i)
  })

  it('rejects a calendar-impossible date', () => {
    expect(() => validateDateRange({ from: '2026-02-30', to: '2026-09-15' })).toThrow(/start date/i)
  })

  it('rejects a range that runs backwards', () => {
    expect(() => validateDateRange({ from: '2026-09-15', to: '2026-06-05' })).toThrow(
      /on or before/i
    )
  })
})

describe('filterItemsByRange', () => {
  const items = [
    { item_name: 'Before', date_added: '2026-06-04' },
    { item_name: 'First day', date_added: '2026-06-05' },
    { item_name: 'Middle', date_added: '2026-07-20' },
    { item_name: 'Last day', date_added: '2026-09-15' },
    { item_name: 'After', date_added: '2026-09-16' }
  ]
  const range = { from: '2026-06-05', to: '2026-09-15' }

  it('includes both ends of the range', () => {
    expect(filterItemsByRange(items, range).map((item) => item.item_name)).toEqual([
      'First day',
      'Middle',
      'Last day'
    ])
  })

  it('excludes the days either side of the range', () => {
    const names = filterItemsByRange(items, range).map((item) => item.item_name)
    expect(names).not.toContain('Before')
    expect(names).not.toContain('After')
  })

  it('returns nothing when the range covers nothing', () => {
    expect(filterItemsByRange(items, { from: '2025-01-01', to: '2025-12-31' })).toEqual([])
  })

  it('leaves the original list untouched', () => {
    filterItemsByRange(items, range)
    expect(items).toHaveLength(5)
  })
})

describe('report naming', () => {
  const range = { from: '2026-06-05', to: '2026-09-15' }

  it('names the file after the range, so a folder sorts chronologically', () => {
    expect(reportFileName(range, 'xlsx')).toBe('report-2026-06-05_to_2026-09-15.xlsx')
    expect(reportFileName(range, 'pdf')).toBe('report-2026-06-05_to_2026-09-15.pdf')
  })

  it('labels the range unambiguously', () => {
    expect(rangeLabel(range)).toBe('2026-06-05 to 2026-09-15')
  })

  it('describes the range for a person to read', () => {
    // Days keep the zero padding the rest of the app shows.
    expect(describeRange(range)).toBe('05 Jun 2026 to 15 Sep 2026')
  })
})
