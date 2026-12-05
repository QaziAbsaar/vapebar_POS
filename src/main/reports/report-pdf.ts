/**
 * Renders an HTML document to a PDF file.
 *
 * The only Electron-aware part of the report: `report-html.ts` decides what the
 * document says, and this hands it to Chromium and writes out the bytes. That
 * split keeps the content and its arithmetic testable under plain Node.
 */

import { BrowserWindow } from 'electron'
import { randomUUID } from 'node:crypto'
import { existsSync, renameSync, unlinkSync } from 'node:fs'
import { unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'

/**
 * The document is written to a scratch file rather than passed as a `data:` URL.
 * A report covering a few thousand rows would otherwise be a multi-megabyte URL,
 * and Chromium caps how much it will navigate to.
 */
function scratchPath(): string {
  return join(tmpdir(), `billmgr-report-${randomUUID()}.html`)
}

function safeUnlink(path: string): void {
  try {
    unlinkSync(path)
  } catch {
    // Best effort. A leftover temporary file is not worth failing the report over.
  }
}

/** Maps a filesystem failure to a sentence a non-technical user can act on. */
function friendlyWriteError(error: unknown): string {
  const code = (error as NodeJS.ErrnoException)?.code
  if (code === 'EBUSY' || code === 'EPERM' || code === 'EACCES') {
    return 'Could not write the report because the file is open. Close it and try again.'
  }
  if (code === 'ENOSPC') {
    return 'There is not enough free disk space to write the report.'
  }
  const message = error instanceof Error ? error.message : String(error)
  return `Could not create the report: ${message}`
}

/**
 * Renders `html` and writes a PDF to `outPath`.
 *
 * The PDF lands in a temporary name first and is renamed into place, so a failure
 * part-way through never leaves a truncated file where a good report was.
 */
export async function renderHtmlToPdf(html: string, outPath: string): Promise<void> {
  const scratch = scratchPath()
  const tempPath = join(dirname(outPath), `.${basename(outPath)}.tmp`)

  await writeFile(scratch, html, 'utf8')

  const window = new BrowserWindow({
    show: false,
    width: 900,
    height: 1200,
    webPreferences: {
      // Nothing in the report runs: it is markup and stylesheet only.
      javascript: false,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false
    }
  })

  try {
    await window.loadFile(scratch)
    const pdf = await window.webContents.printToPDF({
      printBackground: true,
      pageSize: 'A4',
      // Inches. The document declares no page margin of its own, so this is it.
      margins: { top: 0.5, bottom: 0.5, left: 0.5, right: 0.5 }
    })

    try {
      await writeFile(tempPath, pdf)
      // Windows rename cannot replace an existing file, so clear the target first.
      if (existsSync(outPath)) safeUnlink(outPath)
      renameSync(tempPath, outPath)
    } catch (error) {
      safeUnlink(tempPath)
      throw new Error(friendlyWriteError(error))
    }
  } finally {
    window.destroy()
    await unlink(scratch).catch(() => undefined)
  }
}
