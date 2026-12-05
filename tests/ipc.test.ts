import { mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { runBackup } from '../src/main/backup/backup'
import { openDatabase } from './fixture-ledger'
import { registerRestoreHandler } from '../src/main/ipc'
import { writeSettings } from '../src/main/core/settings'

/**
 * The Electron surface `ipc.ts` touches, plus what it registers on it.
 *
 * `ipc.ts` had no test file because it was said to need an Electron app behind it; it needs four
 * properties and a `handle` that records, which is what this is. The registration is captured rather
 * than stubbed away, so the handler under test is the one the app itself gets.
 */
const electron = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, ...args: unknown[]) => unknown>(),
  chosen: ''
}))

vi.mock('electron', () => ({
  BrowserWindow: { fromWebContents: () => null },
  dialog: {
    showOpenDialog: async () => ({ canceled: false, filePaths: [electron.chosen] }),
    showMessageBox: async () => ({ response: 0 })
  },
  ipcMain: {
    handle: (channel: string, handler: (event: unknown, ...args: unknown[]) => unknown) => {
      electron.handlers.set(channel, handler)
    }
  }
}))

const PASSPHRASE = 'correct horse battery staple'
const KEY = 'ab'.repeat(32)

beforeEach(() => {
  electron.handlers.clear()
  electron.chosen = ''
})

describe('registerRestoreHandler', () => {
  it('adopts the ledger key a container carries, through the handler the app registers', async () => {
    // The production restore path, driven end to end: a real keyed ledger, a container written by
    // `runBackup`, and `restoreBackup`'s sixth argument as `ipc.ts` supplies it. Without that
    // argument every backup this app writes is unrestorable by the app that wrote it, and nothing in
    // the suite noticed — `backup-restore.test.ts` drives `restoreBackup` directly with a callback of
    // its own, and the smoke harness cannot open a native file dialog.
    const source = mkdtempSync(join(tmpdir(), 'bm-ipc-src-'))
    const backupDir = join(source, 'backups')
    mkdirSync(backupDir, { recursive: true })
    const billsDir = join(source, 'bills')
    mkdirSync(billsDir, { recursive: true })
    writeFileSync(join(billsDir, 'image-one.jpg'), Buffer.from([0xff, 0xd8, 0xff, 0xe0]))

    const settingsPath = join(source, 'settings.json')
    writeSettings(settingsPath, { backupDir, backupRetention: 30, receiptPrinter: null })

    const sourceRepo = openDatabase(join(source, 'items.db'), KEY)
    sourceRepo.create({
      item_name: 'Ballast',
      price: 4500,
      quantity: 3,
      date_added: '2026-09-21',
      bill_image_path: 'image-one.jpg'
    })

    const { path: container } = await runBackup(
      {
        dbPath: join(source, 'items.db'),
        billsDir,
        settingsPath,
        repo: sourceRepo,
        firstRun: false,
        dbKeyHex: KEY,
        getPassphrase: () => PASSPHRASE,
        lastError: null
      },
      new Date('2026-09-21T14:30:05Z')
    )
    sourceRepo.close()

    // The machine being restored onto: no database, and no key of its own.
    const spare = mkdtempSync(join(tmpdir(), 'bm-ipc-spare-'))
    const spareDb = join(spare, 'items.db')
    electron.chosen = container

    const adopted: string[] = []
    const closeDatabase = vi.fn()
    const relaunch = vi.fn()
    registerRestoreHandler({
      dbPath: spareDb,
      billsDir: join(spare, 'bills'),
      getPassphrase: () => PASSPHRASE,
      closeDatabase,
      relaunch,
      adoptLedgerKey: (hex) => adopted.push(hex)
    })

    const restore = electron.handlers.get('backup:restore')
    expect(restore).toBeTypeOf('function')

    const result = await restore!({ sender: {} })

    expect(result).toEqual({ path: container })
    expect(adopted).toEqual([KEY])
    expect(closeDatabase).toHaveBeenCalled()

    // The assertion that matters: the ledger the restore leaves on the spare machine opens under
    // the key the container carried. A restore that dropped that key would leave a file nothing
    // there can read, and every other assertion in this test would still pass.
    const restored = openDatabase(spareDb, adopted[0]!)
    expect(restored.list().map((item) => item.item_name)).toEqual(['Ballast'])
    restored.close()

    // The restart is the last thing the handler does, so only a handler that ran to completion
    // reaches it.
    expect(relaunch).toHaveBeenCalled()
  })
})

/**
 * Every `ipcMain.handle('…')` in the main process, with the files that register it.
 *
 * Read from source rather than observed at runtime, because the bug this exists to catch is a
 * duplicate registration *between* two functions — and `ipcMain.handle` throws on the second one,
 * taking every handler registered after it down with it. One duplicate left a windowed app with a
 * complete preload bridge and no `items:*` handlers at all, which the smoke harness caught and
 * nothing else did.
 */
function registrations(): Map<string, string[]> {
  const mainProcess = resolve(dirname(fileURLToPath(import.meta.url)), '../src/main')
  const counts = new Map<string, string[]>()

  for (const file of readdirSync(mainProcess)) {
    if (!file.endsWith('.ts')) continue
    const path = join(mainProcess, file)
    if (!statSync(path).isFile()) continue

    for (const [, channel] of readFileSync(path, 'utf8').matchAll(
      /ipcMain\.handle\(\s*'([^']+)'/g
    )) {
      counts.set(channel, [...(counts.get(channel) ?? []), file])
    }
  }

  return counts
}

/**
 * The two lines a launch says out loud, read from source for the same reason the channels above are:
 * `index.ts` cannot be imported without an Electron app behind it, so the function of each line is
 * covered — `refusalLine` in `tests/refusal.test.ts`, `skipped` in `tests/bills.test.ts` — and the
 * call that actually prints it is not. A formatter nothing calls is this project's ordinary shape:
 * green, and saying nothing.
 */
describe('a launch reports its own state on stderr', () => {
  const source = readFileSync(
    join(resolve(dirname(fileURLToPath(import.meta.url)), '../src/main'), 'index.ts'),
    'utf8'
  )

  it('names a refused ledger, not only the status the screens do not read yet', () => {
    // Without this the whole of what a refused launch prints is the renderer's
    // "No handler registered for 'items:list'".
    expect(source).toMatch(/console\.error\(refusalLine\(ledgerStatus\.refusal\)\)/)
  })


  it('is reading a real file, so none of the above can be vacuously true', () => {
    expect(source).toContain('app.whenReady()')
    expect(source.length).toBeGreaterThan(1000)
  })
})

describe('IPC channel registration', () => {
  it('registers every channel exactly once', () => {
    const counts = registrations()
    const duplicated = [...counts]
      .filter(([, files]) => files.length > 1)
      .map(([channel, files]) => `${channel}: ${files.join(', ')}`)

    expect(duplicated).toEqual([])

    // A guard against the guard. A regex that matched nothing would leave the assertion above
    // vacuous, and this file's whole point is that a silently unregistered handler looks like a
    // working app.
    expect(counts.size).toBeGreaterThan(10)
    expect(counts.has('sales:create')).toBe(true)
    expect(counts.has('backup:restore')).toBe(true)
    expect(counts.has('ledger:status')).toBe(true)
  })
})
