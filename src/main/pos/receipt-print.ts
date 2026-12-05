import { app, BrowserWindow, shell } from 'electron'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { PDF_PRINTER } from '../../shared/types'

/**
 * Prints receipt HTML without a dialog, on `printer` (a system printer name) or, when
 * null, the system default. The thermal printer's driver should have its paper set to
 * the 80mm roll.
 *
 * With `PDF_PRINTER`, or with no printer chosen on a machine that has no default, the
 * receipt is saved as an 80mm-wide PDF under Documents/Vapebar Receipts and opened, so
 * a bill never lands on whichever office printer happens to be listed first.
 * Returns the PDF's path, or '' when it went to a printer.
 */
export async function printReceipt(html: string, printer: string | null, fileName: string): Promise<string> {
  const window = new BrowserWindow({
    show: false,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false }
  })
  try {
    await window.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`)
    const toPdf =
      printer === PDF_PRINTER ||
      (printer === null && !(await window.webContents.getPrintersAsync()).some((p) => (p as { isDefault?: boolean }).isDefault))
    if (toPdf) return await savePdf(window, fileName)

    await new Promise<void>((resolve, reject) => {
      window.webContents.print(
        {
          silent: true,
          printBackground: false,
          margins: { marginType: 'none' },
          ...(printer ? { deviceName: printer } : {})
        },
        (ok, reason) =>
          ok ? resolve() : reject(new Error(`The receipt did not print (${reason}). Check the printer is on, and chosen under Settings.`))
      )
    })
    return ''
  } finally {
    window.destroy()
  }
}

async function savePdf(window: BrowserWindow, fileName: string): Promise<string> {
  // As long as the receipt itself, like a strip off the roll. 96 CSS px to the inch.
  const heightPx: number = await window.webContents.executeJavaScript('document.body.scrollHeight')
  const pdf = await window.webContents.printToPDF({
    pageSize: { width: 80 / 25.4, height: Math.max(heightPx + 24, 200) / 96 },
    margins: { marginType: 'none' },
    printBackground: false
  })
  const dir = join(app.getPath('documents'), 'Vapebar Receipts')
  mkdirSync(dir, { recursive: true })
  const path = join(dir, `${fileName}.pdf`)
  writeFileSync(path, pdf)
  void shell.openPath(path)
  return path
}
