import { describe, expect, it } from 'vitest'
import { grandTotalCents, lineTotalCents, totalUnits } from '../src/shared/totals'

describe('lineTotalCents', () => {
  it('multiplies the unit price by the quantity', () => {
    // Rs 1000.00 each, two of them.
    expect(lineTotalCents(100_000, 2)).toBe(200_000)
  })

  it('leaves a single unit at its unit price', () => {
    expect(lineTotalCents(4500, 1)).toBe(4500)
  })

  it('stays an exact integer for values that drift as floats', () => {
    // 0.10 × 3 is 0.30000000000000004 as a float.
    expect(lineTotalCents(10, 3)).toBe(30)
    expect(Number.isInteger(lineTotalCents(10, 3))).toBe(true)
  })

  it('handles a free item and a zero quantity', () => {
    expect(lineTotalCents(0, 5)).toBe(0)
    expect(lineTotalCents(4500, 0)).toBe(0)
  })
})

describe('grandTotalCents', () => {
  const rows = [
    { price: 4500, quantity: 3 }, // 13500
    { price: 1250, quantity: 1 }, // 1250
    { price: 800, quantity: 2 } // 1600
  ]

  it('sums the line totals, not the unit prices', () => {
    expect(grandTotalCents(rows)).toBe(16_350)
  })

  it('is zero for no rows', () => {
    expect(grandTotalCents([])).toBe(0)
  })
})

describe('totalUnits', () => {
  it('counts every unit across the rows', () => {
    expect(totalUnits([{ quantity: 3 }, { quantity: 1 }, { quantity: 2 }])).toBe(6)
  })

  it('is zero for no rows', () => {
    expect(totalUnits([])).toBe(0)
  })
})
