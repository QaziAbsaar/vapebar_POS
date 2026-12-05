import { BrowserWindow, dialog, ipcMain } from 'electron'
import { join } from 'node:path'
import { reportFileName, validateDateRange, type DateRange } from '../shared/report'
import type {
  BackupResult,
  ExportResult,
  LedgerStatus,
  ProductInput,
  ReportLine,
  ReturnInput,
  SaleInput
} from '../shared/types'
import { isValidIsoDate } from '../shared/dates'
import { readStatus, restoreBackup, runBackup } from './backup/backup'
import type { BackupContext } from './backup/backup'
import { readSettings, writeSettings } from './core/settings'
import { buildDayCloseHtml, buildReceiptHtml, buildRefundHtml } from './pos/receipt-html'
import { printReceipt } from './pos/receipt-print'
import type { PosStore } from './pos/store'
import { reportExcelToDirectory } from './reports/excel'
import { buildReportHtml } from './reports/report-html'
import { renderHtmlToPdf } from './reports/report-pdf'

export interface IpcContext {
  store: PosStore
  /** settings.json, for the receipt printer choice. */
  settingsPath: string
  /** Absolute path to the user's Desktop, resolved once at startup. */
  desktopDir: string
  /**
   * Opens (or focuses) the report window.
   *
   * Passed in rather than implemented here: `index.ts` is the only module that
   * creates windows, and keeping that in one place is what lets this file stay a
   * thin registration layer.
   */
  openReportWindow(): void
  /** Backup wiring. See src/main/backup.ts. */
  backup: BackupContext
  /**
   * Writes the chosen backup folder into settings.
   *
   * Returns nothing, and deliberately: the folder the renderer is told about is the one
   * the picker handed back, not a path re-read from settings. Returning "the stored value"
   * would invite a caller to normalise the path on the way in, at which point the two
   * answers differ — the renderer would hold the raw pick while the next `backupStatus`
   * reports the normalised one, and a card that displays both would be showing two paths
   * for one folder.
   */
  setBackupDir(dir: string): void
  /** Closes the database so its files can be replaced by a restore. */
  closeDatabase(): void
  /** Relaunches the app, after a restore has replaced the data. */
  relaunch(): void
  /**
   * Stores the backup passphrase, wrapped by the operating system keystore.
   *
   * Passed in rather than reached for, like everything else here: `index.ts` owns the
   * passphrase store, and this file stays a thin registration layer that cannot be the
   * reason a secret ends up somewhere it should not.
   */
  setPassphrase(value: string): void
}

/**
 * The parts of a restore that do not depend on an open ledger.
 *
 * Split out because a restore is the only action the refusal screen offers, and on that screen
 * there is no ledger to open — so `IpcContext`, which is built around one, does not exist yet.
 * `index.ts` is therefore its only caller, and it registers this once, before it creates a window,
 * so the same handler serves the refusal screen and the working one.
 */
export interface RestoreContext {
  /** The live ledger file a restore replaces. */
  dbPath: string
  /** Absolute path to the directory holding product images. */
  billsDir: string
  /** The backup passphrase, or null when none has been set. */
  getPassphrase(): string | null
  /** Closes the database so its files can be replaced by a restore. */
  closeDatabase(): void
  /** Relaunches the app, after a restore has replaced the data. */
  relaunch(): void
  /**
   * Wraps the ledger key a container carries for this machine.
   *
   * Passed in rather than imported so this file never holds a keystore, and so `backup.ts` can
   * take it as a callback and stay free of `electron`.
   */
  adoptLedgerKey(hex: string): void
}

function assertId(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) {
    throw new Error('That record could not be found.')
  }
  return value
}

function assertDate(value: unknown): string {
  if (!isValidIsoDate(value)) throw new Error('Please pick a valid date.')
  return value
}

function assertObject<T>(value: unknown): T {
  if (!value || typeof value !== 'object') throw new Error('No details were provided.')
  return value as T
}

export function registerIpcHandlers(ctx: IpcContext): void {
  // No restore registration here. `index.ts` registers it before it creates a window, because a
  // refused launch has no ledger and therefore never reaches this function at all — and its six
  // arguments are the same ones, so registering it a second time here was the whole of the bug:
  // `ipcMain.handle` throws on a channel registered twice, and it threw before the first handler
  // below, leaving a window with a bridge and no ledger behind it.
  ipcMain.handle('brands:list', () => ctx.store.listBrands())
  ipcMain.handle('brands:create', (_e, name: unknown) => ctx.store.createBrand(name as string))
  ipcMain.handle('products:list', () => ctx.store.listProducts())
  ipcMain.handle('products:create', (_e, input: unknown) =>
    ctx.store.createProduct(assertObject<ProductInput>(input))
  )
  ipcMain.handle('products:update', (_e, id: unknown, input: unknown) =>
    ctx.store.updateProduct(assertId(id), assertObject<ProductInput>(input))
  )
  ipcMain.handle('products:adjust-stock', (_e, id: unknown, delta: unknown) =>
    ctx.store.adjustStock(assertId(id), delta as number)
  )
  ipcMain.handle('products:archive', (_e, id: unknown) => {
    ctx.store.archiveProduct(assertId(id))
    return { ok: true as const }
  })
  ipcMain.handle('sales:create', (_e, input: unknown) =>
    ctx.store.createSale(assertObject<SaleInput>(input))
  )
  /**
   * Prints on the chosen receipt printer. A failed print comes back as a value: the
   * sale or refund is already saved, so the screen offers "reprint" instead.
   */
  async function print(fileName: string, html: () => string): Promise<ExportResult> {
    try {
      return { path: await printReceipt(html(), readSettings(ctx.settingsPath).receiptPrinter, fileName) }
    } catch (error) {
      return { error: error instanceof Error ? error.message : String(error) }
    }
  }

  ipcMain.handle('receipt:print', (_e, id: unknown, tendered: unknown) =>
    print(`receipt-${Number(id)}`, () => {
      const sale = ctx.store.getSale(assertId(id))
      if (!sale) throw new Error('That sale could not be found.')
      const cash = typeof tendered === 'number' && Number.isInteger(tendered) ? tendered : null
      return buildReceiptHtml(sale, cash)
    })
  )
  ipcMain.handle('refund:print', (_e, id: unknown) =>
    print(`refund-${Number(id)}`, () => {
      const ret = ctx.store.getReturn(assertId(id))
      if (!ret) throw new Error('That refund could not be found.')
      return buildRefundHtml(ret)
    })
  )
  ipcMain.handle('day-close:print', (_e, date: unknown) =>
    print(`day-close-${String(date)}`, () => buildDayCloseHtml(ctx.store.dayClose(assertDate(date))))
  )
  ipcMain.handle('printer:test', () =>
    print('test-receipt', () =>
      buildReceiptHtml({
        id: 0, sale_date: '', created_at: 'Test print', subtotal: 0, discount: 0, total: 0,
        payment: 'cash', note: null, refunded: 0,
        lines: [{ id: 0, returned: 0, product_id: 0, item_name: 'Printer test - 80mm', price: 0, quantity: 1 }]
      })
    )
  )
  ipcMain.handle('printer:list', async (event) => ({
    printers: (await event.sender.getPrintersAsync()).map((p) => ({
      name: p.name,
      displayName: p.displayName || p.name,
      isDefault: Boolean((p as { isDefault?: boolean }).isDefault)
    })),
    selected: readSettings(ctx.settingsPath).receiptPrinter
  }))
  ipcMain.handle('printer:set', (_e, name: unknown) => {
    const receiptPrinter = typeof name === 'string' && name.length > 0 ? name : null
    writeSettings(ctx.settingsPath, { ...readSettings(ctx.settingsPath), receiptPrinter })
    return { ok: true as const }
  })
  ipcMain.handle('sales:get', (_e, id: unknown) => ctx.store.getSale(assertId(id)))
  ipcMain.handle('returns:create', (_e, input: unknown) =>
    ctx.store.createReturn(assertObject<ReturnInput>(input))
  )
  ipcMain.handle('day-close:get', (_e, date: unknown) => ctx.store.dayClose(assertDate(date)))
  ipcMain.handle('sales:list', (_e, range: unknown) =>
    ctx.store.listSales(validateDateRange(range as DateRange))
  )

  ipcMain.handle('report:open-window', () => {
    ctx.openReportWindow()
    return { ok: true as const }
  })

  /**
   * The date-range report, as a spreadsheet or as a PDF.
   *
   * Both read the same rows through the same filter and the same total arithmetic,
   * so the two files can never disagree. A bad range comes back as a message
   * rather than a rejection, so the user reads the reason in a toast.
   */
  async function reportItems(rawRange: unknown): Promise<{ range: DateRange; items: ReportLine[] }> {
    const range = validateDateRange(rawRange as DateRange)
    return { range, items: ctx.store.reportLines(range) }
  }

  ipcMain.handle('report:excel', async (_event, rawRange: unknown): Promise<ExportResult> => {
    try {
      const { range, items } = await reportItems(rawRange)
      const path = await reportExcelToDirectory(items, range, ctx.desktopDir, new Date())
      return { path }
    } catch (error) {
      return { error: error instanceof Error ? error.message : String(error) }
    }
  })

  ipcMain.handle('report:pdf', async (_event, rawRange: unknown): Promise<ExportResult> => {
    try {
      const { range, items } = await reportItems(rawRange)
      const now = new Date()
      const path = join(ctx.desktopDir, reportFileName(range, 'pdf'))
      await renderHtmlToPdf(buildReportHtml(items, range, now), path)
      return { path }
    } catch (error) {
      return { error: error instanceof Error ? error.message : String(error) }
    }
  })

  ipcMain.handle('backup:status', () => readStatus(ctx.backup))

  ipcMain.handle('backup:run', async (): Promise<BackupResult> => {
    try {
      const { path } = await runBackup(ctx.backup)
      ctx.backup.lastError = null
      return { path }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      ctx.backup.lastError = message
      return { error: message }
    }
  })

  ipcMain.handle('backup:choose-folder', async (event): Promise<string | null> => {
    const owner = BrowserWindow.fromWebContents(event.sender)
    const options: Electron.OpenDialogOptions = {
      title: 'Choose a folder for backups',
      properties: ['openDirectory', 'createDirectory']
    }

    const result = owner
      ? await dialog.showOpenDialog(owner, options)
      : await dialog.showOpenDialog(options)

    if (result.canceled || !result.filePaths[0]) return null
    ctx.setBackupDir(result.filePaths[0])
    return result.filePaths[0]
  })

  ipcMain.handle('backup:set-passphrase', (_event, rawPassphrase: unknown) => {
    // Trimmed before it is measured, and the trimmed value is what gets stored. A length
    // test on the raw string accepts twelve spaces, which is a passphrase no one typed on
    // purpose and nobody could type again — and pasting a passphrase is ordinary, so
    // surrounding whitespace is the common accident rather than the exotic one. Storing the
    // trimmed value, rather than validating one string and keeping another, is what makes
    // the length test mean anything: otherwise the archive key has spaces the next person
    // will not reproduce.
    const passphrase = typeof rawPassphrase === 'string' ? rawPassphrase.trim() : ''
    if (passphrase.length < 12) {
      throw new Error('Please choose a backup passphrase of at least 12 characters.')
    }
    ctx.setPassphrase(passphrase)
    return { ok: true as const }
  })
}

/**
 * Reports where the ledger's encryption has got to.
 *
 * Registered separately from everything else because it is the one call that has to answer on a
 * machine with no ledger: the refusal screen reads it, and so does the backup card to know what to
 * say about encryption. It reads a live getter rather than a value, so it is correct whichever
 * order startup registers things in.
 */
export function registerLedgerStatusHandler(read: () => LedgerStatus): void {
  ipcMain.handle('ledger:status', () => read())
}

/**
 * Restores and then restarts. The database connection has to be closed before the
 * file is replaced, and the app has to restart because the ledger it currently
 * holds in memory is no longer the one on disk.
 *
 * Exported and separate from `registerIpcHandlers` because it is the action the refusal screen
 * offers, and a refused launch never gets as far as an open ledger. Registered by `index.ts` and
 * nowhere else.
 */
export function registerRestoreHandler(ctx: RestoreContext): void {
  ipcMain.handle('backup:restore', async (event): Promise<BackupResult | { cancelled: true }> => {
    const owner = BrowserWindow.fromWebContents(event.sender)
    const options: Electron.OpenDialogOptions = {
      title: 'Choose a backup file',
      properties: ['openFile'],
      filters: [{ name: 'Vapebar backup', extensions: ['vbbackup'] }]
    }

    const picked = owner
      ? await dialog.showOpenDialog(owner, options)
      : await dialog.showOpenDialog(options)

    if (picked.canceled || !picked.filePaths[0]) return { cancelled: true as const }

    const passphrase = ctx.getPassphrase()
    if (!passphrase) {
      return { error: 'Enter the backup passphrase before restoring.' }
    }

    let skipped: string[] = []
    // Set by the close below, and read by the catch: a failure after the database has been closed
    // cannot be answered with a toast, because this process no longer has a ledger to work from.
    let closed = false
    try {
      // closeDatabase is passed as beforeWrite, not called up front: restoreBackup
      // decrypts and validates first, so a mistyped passphrase leaves a working
      // application behind instead of a closed database and a broken screen.
      //
      // The container's own ledger key is adopted last, between the close and the rename, for the
      // reason given in `restoreBackup`. Without this sixth argument a keyed container is refused
      // outright by that function's own guard, which would make every backup this app writes
      // unrestorable by the app that wrote it.
      const restored = await restoreBackup(
        picked.filePaths[0],
        passphrase,
        ctx.dbPath,
        ctx.billsDir,
        () => {
          ctx.closeDatabase()
          closed = true
        },
        (hex) => ctx.adoptLedgerKey(hex)
      )
      skipped = restored.skipped
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)

      // The one failure that cannot be handed back as a message. `restoreBackup` closes the
      // connection only after the ledger is staged and every image written, so everything behind
      // this point is a failure of the two remaining steps — adopting the key, or the rename.
      // Either way the app is left holding a closed connection, and a toast would land on a
      // screen that can no longer read anything: worse, it would look like an error the clerk
      // could retry from. It cannot. Restarting is what clears it, and on the one path where the
      // key was adopted but the rename did not follow, the restart is also what puts the office on
      // the refusal screen with the restore action it needs.
      if (closed) {
        const notice: Electron.MessageBoxOptions = {
          type: 'error',
          title: 'The restore did not finish',
          message: 'Vapebar has to restart before it can be used again.',
          detail: `${message}\n\nThe ledger on this machine was not replaced. Vapebar will now restart.`
        }
        if (owner) await dialog.showMessageBox(owner, notice)
        else await dialog.showMessageBox(notice)

        ctx.relaunch()
        return { error: message }
      }

      return { error: message }
    }

    // Blocking, and before the relaunch, because this is the only moment it can be said.
    // The restore carries on without an image it cannot safely write, so the ledger comes
    // back with rows pointing at files that are not there — and a clerk who is not told
    // finds out one bill at a time, months later, possibly after the drive holding the
    // originals is gone. A toast would not survive the restart that follows.
    if (skipped.length > 0) {
      const notice: Electron.MessageBoxOptions = {
        type: 'warning',
        title: 'Some product images were not restored',
        message: `The ledger was restored, but ${skipped.length} image file(s) could not be written.`,
        detail: `${skipped.join('\n')}\n\nThose products are in the ledger but their images are missing. Restore them from another backup if one has them.`
      }
      // Same owner-or-not shape as the open dialog above: `owner` is null when the
      // window has already gone, and the one-argument overload is what takes its place.
      if (owner) await dialog.showMessageBox(owner, notice)
      else await dialog.showMessageBox(notice)
    }

    ctx.relaunch()
    return { path: picked.filePaths[0] }
  })
}
