import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS, readSettings, writeSettings } from '../src/main/core/settings'

function settingsPath(): string {
  return join(mkdtempSync(join(tmpdir(), 'bm-settings-')), 'settings.json')
}

describe('readSettings', () => {
  it('returns the defaults when the file is missing', () => {
    expect(readSettings(settingsPath())).toEqual(DEFAULT_SETTINGS)
  })

  it('returns the defaults when the file is not valid JSON', () => {
    const path = settingsPath()
    writeFileSync(path, 'not json at all')
    expect(readSettings(path)).toEqual(DEFAULT_SETTINGS)
  })

  it('returns the defaults when the file holds a JSON array, not an object', () => {
    const path = settingsPath()
    writeFileSync(path, '[1, 2, 3]')
    expect(readSettings(path)).toEqual(DEFAULT_SETTINGS)
  })

  it('falls back per field when a value has the wrong type', () => {
    const path = settingsPath()
    writeFileSync(path, JSON.stringify({ backupDir: 42, backupRetention: 'thirty' }))
    expect(readSettings(path)).toEqual(DEFAULT_SETTINGS)
  })

  it('reads back what was written', () => {
    const path = settingsPath()
    writeSettings(path, { backupDir: 'D:\\backups', backupRetention: 7, receiptPrinter: null })
    expect(readSettings(path)).toEqual({ backupDir: 'D:\\backups', backupRetention: 7, receiptPrinter: null })
  })

  it('rejects a nonsensical retention value rather than honouring it', () => {
    const path = settingsPath()
    writeFileSync(path, JSON.stringify({ backupDir: null, backupRetention: 0 }))
    expect(readSettings(path).backupRetention).toBe(DEFAULT_SETTINGS.backupRetention)
  })
})
