import { describe, expect, it } from 'vitest'
import {
  centsToInputValue,
  dateToIso,
  formatCents,
  formatDate,
  formatQuantityLine,
  isoToDate,
  parsePriceToCents,
  parseQuantity,
  quantityToInputValue,
  todayIso
} from '../src/renderer/src/lib/format'


describe('parsePriceToCents', () => {
  it('parses whole and decimal amounts into cents', () => {
    expect(parsePriceToCents('45')).toBe(4500)
    expect(parsePriceToCents('45.5')).toBe(4550)
    expect(parsePriceToCents('45.50')).toBe(4550)
    expect(parsePriceToCents('0')).toBe(0)
    expect(parsePriceToCents('0.01')).toBe(1)
    expect(parsePriceToCents('0.99')).toBe(99)
    expect(parsePriceToCents('1234567.89')).toBe(123456789)
  })

  it('strips the currency however the user writes it', () => {
    expect(parsePriceToCents(' Rs 1,299.99 ')).toBe(129999)
    expect(parsePriceToCents('Rs 45.00')).toBe(4500)
    expect(parsePriceToCents('Rs.4500')).toBe(450000)
    expect(parsePriceToCents('PKR 4500')).toBe(450000)
    expect(parsePriceToCents('pkr4500')).toBe(450000)
    expect(parsePriceToCents('₨4500')).toBe(450000)
  })

  it('rejects anything finer than a cent', () => {
    expect(() => parsePriceToCents('45.123')).toThrow(/two decimal places/)
  })

  it('rejects non-numeric input', () => {
    for (const bad of ['', '   ', 'abc', '4a', '45.', '.45', '-5', '1e3']) {
      expect(() => parsePriceToCents(bad)).toThrow()
    }
  })
})

describe('formatCents', () => {
  it('renders cents as a rupee amount', () => {
    expect(formatCents(4500)).toBe('Rs 45.00')
    expect(formatCents(0)).toBe('Rs 0.00')
    expect(formatCents(5)).toBe('Rs 0.05')
    expect(formatCents(99)).toBe('Rs 0.99')
    expect(formatCents(123456789)).toBe('Rs 1,234,567.89')
  })

  it('groups large rupee amounts in threes, not lakhs', () => {
    // 12,345,678.90 — Pakistani amounts are written this way in banking software,
    // not with the lakh/crore grouping that en-IN would produce.
    expect(formatCents(1234567890)).toBe('Rs 12,345,678.90')
  })

  it('renders a negative amount with the sign outside the symbol', () => {
    expect(formatCents(-4500)).toBe('-Rs 45.00')
  })
})

describe('money round-trip', () => {
  it('survives parse -> format -> parse for a spread of values', () => {
    const samples = ['0.01', '0.99', '1.00', '19.99', '45.50', '999.95', '10000.00']

    for (const sample of samples) {
      const cents = parsePriceToCents(sample)
      const reParsed = parsePriceToCents(centsToInputValue(cents))
      expect(reParsed).toBe(cents)
    }
  })

  it('sums without floating point drift', () => {
    // 0.1 + 0.2 in floats is 0.30000000000000004. In cents it is exactly 30.
    const prices = ['0.10', '0.20'].map(parsePriceToCents)
    const total = prices.reduce((sum, cents) => sum + cents, 0)

    expect(total).toBe(30)
    expect(formatCents(total)).toBe('Rs 0.30')
  })
})

describe('date helpers', () => {
  it('formats an ISO date for display', () => {
    expect(formatDate('2026-09-16')).toBe('16 Sep 2026')
    expect(formatDate('2026-01-01')).toBe('01 Jan 2026')
  })

  it('passes an unparseable string through untouched', () => {
    expect(formatDate('not-a-date')).toBe('not-a-date')
  })

  it('round-trips ISO to Date and back', () => {
    for (const iso of ['2026-01-01', '2026-09-16', '2024-02-29', '2026-12-31']) {
      expect(dateToIso(isoToDate(iso)!)).toBe(iso)
    }
  })

  it('builds a local calendar date, not a UTC one', () => {
    // 1 Jan 2026 at 00:30 local would be 31 Dec 2025 in UTC for eastern zones.
    expect(todayIso(new Date(2026, 0, 1, 0, 30))).toBe('2026-01-01')
    expect(todayIso(new Date(2026, 11, 31, 23, 30))).toBe('2026-12-31')
  })

  it('returns undefined for malformed input', () => {
    expect(isoToDate('16/09/2026')).toBeUndefined()
    expect(isoToDate('')).toBeUndefined()
  })
})

describe('parseQuantity', () => {
  it('parses whole numbers', () => {
    expect(parseQuantity('1')).toBe(1)
    expect(parseQuantity('3')).toBe(3)
    expect(parseQuantity('250')).toBe(250)
  })

  it('tolerates surrounding whitespace', () => {
    expect(parseQuantity('  7  ')).toBe(7)
  })

  it('rejects an empty field with a prompt rather than a complaint', () => {
    expect(() => parseQuantity('')).toThrow(/please enter a quantity/i)
    expect(() => parseQuantity('   ')).toThrow(/please enter a quantity/i)
  })

  it('rejects fractions, which have no meaning for a count of things', () => {
    expect(() => parseQuantity('1.5')).toThrow(/whole numbers only/i)
    expect(() => parseQuantity('2.0')).toThrow(/whole numbers only/i)
  })

  it('rejects anything that is not a number', () => {
    expect(() => parseQuantity('three')).toThrow(/whole numbers only/i)
    expect(() => parseQuantity('-2')).toThrow(/whole numbers only/i)
    expect(() => parseQuantity('1e3')).toThrow(/whole numbers only/i)
  })

  it('rejects zero', () => {
    expect(() => parseQuantity('0')).toThrow(/at least 1/i)
  })
})

describe('quantityToInputValue', () => {
  it('renders a stored quantity for an editable field', () => {
    expect(quantityToInputValue(3)).toBe('3')
  })

  it('never offers something below one', () => {
    expect(quantityToInputValue(0)).toBe('1')
    expect(quantityToInputValue(-4)).toBe('1')
  })
})

describe('formatQuantityLine', () => {
  it('is just the price for a single unit', () => {
    expect(formatQuantityLine(1, 4500)).toBe('Rs 45.00')
  })

  it('spells out the multiplication above one unit', () => {
    expect(formatQuantityLine(3, 1250)).toBe('3 × Rs 12.50 = Rs 37.50')
  })

  it('groups thousands in the multiplied amount', () => {
    expect(formatQuantityLine(2, 100_000)).toBe('2 × Rs 1,000.00 = Rs 2,000.00')
  })
})
