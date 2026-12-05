import { describe, expect, it } from 'vitest'
import { createScanDetector } from '../src/renderer/src/lib/scanner'

function feed(keys: string[], gap: number): (string | null)[] {
  const d = createScanDetector()
  return keys.map((k, i) => d.feed(k, 1000 + i * gap))
}

describe('scan detector', () => {
  it('reports a fast burst ending in Enter', () => {
    expect(feed([...'6971234567890', 'Enter'], 8).at(-1)).toBe('6971234567890')
  })

  it('ignores a person typing', () => {
    expect(feed([...'6971234567890', 'Enter'], 120).at(-1)).toBeNull()
  })

  it('ignores short bursts and a slow Enter', () => {
    expect(feed([...'abc', 'Enter'], 5).at(-1)).toBeNull()
    const d = createScanDetector()
    ;[...'12345678'].forEach((k, i) => d.feed(k, i * 5))
    expect(d.feed('Enter', 500)).toBeNull()
  })

  it('starts fresh after a pause, so earlier typing does not prefix the code', () => {
    const d = createScanDetector()
    d.feed('x', 0)
    ;[...'12345678'].forEach((k, i) => d.feed(k, 1000 + i * 5))
    expect(d.feed('Enter', 1045)).toBe('12345678')
  })
})
