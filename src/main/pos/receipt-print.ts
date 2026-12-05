import { BrowserWindow } from 'electron'

/**
 * Prints receipt HTML without a dialog, on `printer` (a system printer name) or, when
 * null, the system default. The thermal printer's driver should have its paper set to
 * the 80mm roll.
 */
export async function printReceipt(html: string, printer: string | null = null): Promise<void> {
  const window = new BrowserWindow({
    show: false,
    webPreferences: { javascript: false, sandbox: true, contextIsolation: true, nodeIntegration: false }
  })
  try {
    await window.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`)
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
  } finally {
    window.destroy()
  }
}
