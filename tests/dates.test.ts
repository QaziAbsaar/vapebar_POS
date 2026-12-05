import { describe, expect, it } from 'vitest'
import {
  formatDisplayDate,
  formatStamp,
  isValidIsoDate,
  isoToLocalDate,
  todayIso
} from '../src/shared/dates'

describe('isValidIsoDate', () => {
  it('accepts a real calendar date', () => {
    expect(isValidIsoDate('2026-09-16')).toBe(true)
    expect(isValidIsoDate('2024-02-29')).toBe(true)
  })

  it('rejects malformed strings', () => {
    for (const bad of ['', '16-09-2026', '2026-9-16', '2026/09/16', 'yesterday', '2026-09-16T00:00']) {
      expect(isValidIsoDate(bad)).toBe(false)
    }
  })

  it('rejects dates that do not exist rather than rolling them over', () => {
    expect(isValidIsoDate('2026-02-30')).toBe(false)
    expect(isValidIsoDate('2025-02-29')).toBe(false)
    expect(isValidIsoDate('2026-13-01')).toBe(false)
    expect(isValidIsoDate('2026-00-10')).toBe(false)
    expect(isValidIsoDate('2026-04-31')).toBe(false)
  })

  it('rejects values that are not strings', () => {
    expect(isValidIsoDate(undefined)).toBe(false)
    expect(isValidIsoDate(null)).toBe(false)
    expect(isValidIsoDate(20260916)).toBe(false)
  })
})

describe('formatDisplayDate', () => {
  it('renders a date for a person to read', () => {
    expect(formatDisplayDate('2026-09-16')).toBe('16 Sep 2026')
    expect(formatDisplayDate('2026-06-05')).toBe('05 Jun 2026')
  })

  it('returns an unparseable value unchanged rather than inventing a date', () => {
    expect(formatDisplayDate('not a date')).toBe('not a date')
  })
})

describe('todayIso', () => {
  it('reads the local calendar day, not the UTC one', () => {
    // Late evening local time is already tomorrow in UTC for some offsets.
    expect(todayIso(new Date(2026, 8, 16, 23, 30))).toBe('2026-09-16')
    expect(todayIso(new Date(2026, 0, 1, 0, 0))).toBe('2026-01-01')
  })
})

describe('isoToLocalDate', () => {
  it('produces a date at local midnight', () => {
    const date = isoToLocalDate('2026-09-16')!
    expect(date.getFullYear()).toBe(2026)
    expect(date.getMonth()).toBe(8)
    expect(date.getDate()).toBe(16)
    expect(date.getHours()).toBe(0)
  })

  it('returns undefined for an unparseable value', () => {
    expect(isoToLocalDate('nope')).toBeUndefined()
  })
})

describe('formatStamp', () => {
  it('writes the date and time out unambiguously', () => {
    // 9/16/2026 would be read as 9 September by half the world.
    expect(formatStamp(new Date(2026, 8, 16, 16, 43))).toBe('16 Sep 2026 at 4:43 pm')
  })

  it('handles midnight and noon, which a naive 12-hour clock gets wrong', () => {
    expect(formatStamp(new Date(2026, 0, 5, 0, 7))).toBe('05 Jan 2026 at 12:07 am')
    expect(formatStamp(new Date(2026, 0, 5, 12, 0))).toBe('05 Jan 2026 at 12:00 pm')
  })

  it('pads the minutes', () => {
    expect(formatStamp(new Date(2026, 0, 5, 23, 5))).toBe('05 Jan 2026 at 11:05 pm')
  })
})
