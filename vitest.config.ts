import { resolve } from 'node:path'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    // Everything under test is plain Node: db.ts, bills.ts and excel.ts take
    // their paths as arguments and never import electron.
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    globals: false,
    // These are integration-shaped tests: they build real encrypted containers and
    // do the real key derivation inside them, so a test's cost tracks how many
    // containers it builds rather than how much logic it covers. The 5s default is
    // sized for unit tests, and the tests that build two containers already reach
    // 2-3s under load. On a CI runner slower than this one they cross it, and a
    // release job that fails on timing rather than on behaviour is not one that can
    // be debugged from here.
    testTimeout: 20_000
  },
  resolve: {
    alias: {
      '@': resolve(__dirname, 'src/renderer/src'),
      '@shared': resolve(__dirname, 'src/shared')
    }
  }
})
