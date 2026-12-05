import ExcelJS from 'exceljs'
import { existsSync, renameSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { CURRENCY_NUMBER_FORMAT } from '../../shared/currency'
import { formatStamp } from '../../shared/dates'
import { describeRange, reportFileName, type DateRange } from '../../shared/report'
import { grandTotalCents, lineTotalCents, totalUnits } from '../../shared/totals'
import type { ReportLine } from '../../shared/types'

/**
 * Builds an .xlsx workbook from the stored items.
 *
 * `buildWorkbook` is a pure function of its input so the row mapping and the
 * total arithmetic can be unit tested without touching a filesystem.
 */

const CURRENCY_FORMAT = CURRENCY_NUMBER_FORMAT
const HEADER_FILL: ExcelJS.Fill = {
  type: 'pattern',
  pattern: 'solid',
  fgColor: { argb: 'FFE4E4E7' }
}

/** Cents to a decimal amount. The sum is always computed in cents, then converted once. */
function centsToAmount(cents: number): number {
  return cents / 100
}

function pad(value: number): string {
  return String(value).padStart(2, '0')
}

/** Local-time stamp suitable for a filename: 2026-09-16_1412 */
export function exportTimestamp(now: Date): string {
  return (
    `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}` +
    `_${pad(now.getHours())}${pad(now.getMinutes())}`
  )
}

function styleHeaderRow(row: ExcelJS.Row): void {
  row.font = { bold: true }
  row.fill = HEADER_FILL
  row.alignment = { vertical: 'middle' }
}

function friendlyWriteError(error: unknown): string {
  const code = (error as NodeJS.ErrnoException)?.code
  if (code === 'EBUSY' || code === 'EPERM' || code === 'EACCES') {
    return 'Could not write the file because it is open in Excel. Close it and try again.'
  }
  if (code === 'ENOSPC') {
    return 'There is not enough free disk space to write the file.'
  }
  const message = error instanceof Error ? error.message : String(error)
  return `Could not create the spreadsheet: ${message}`
}

/**
 * Builds the date-range report as a workbook.
 *
 * One sheet, laid out as a document rather than a working sheet: a title block
 * naming the range, then the rows, then a total. This is the sheet the user hands
 * to someone, so it has no autofilter and no frozen panes.
 */
export function buildReportWorkbook(items: ReportLine[], range: DateRange, now: Date): ExcelJS.Workbook {
  const workbook = new ExcelJS.Workbook()
  workbook.creator = 'Vapebar'
  workbook.created = now

  const units = totalUnits(items)
  const total = grandTotalCents(items)

  const sheet = workbook.addWorksheet('Report')
  sheet.columns = [
    { key: 'date_added', width: 14 },
    { key: 'item_name', width: 36 },
    { key: 'quantity', width: 8 },
    { key: 'price', width: 14, style: { numFmt: CURRENCY_FORMAT } },
    { key: 'line_total', width: 16, style: { numFmt: CURRENCY_FORMAT } }
  ]

  const title = sheet.addRow({ item_name: 'Vapebar — sales report' })
  title.font = { bold: true, size: 14 }
  sheet.addRow({ item_name: describeRange(range) }).font = { bold: true }
  sheet.addRow({
    item_name: `${items.length} ${items.length === 1 ? 'row' : 'rows'} · ${units} ${
      units === 1 ? 'unit' : 'units'
    } · generated ${formatStamp(now)}`
  })
  sheet.addRow({})

  styleHeaderRow(
    sheet.addRow({
      date_added: 'Date',
      item_name: 'Item',
      quantity: 'Qty',
      price: 'Unit price',
      line_total: 'Total'
    })
  )

  for (const item of items) {
    sheet.addRow({
      date_added: item.date_added,
      item_name: item.item_name,
      quantity: item.quantity,
      price: centsToAmount(item.price),
      line_total: centsToAmount(lineTotalCents(item.price, item.quantity))
    })
  }

  const totalRow = sheet.addRow({
    item_name: 'TOTAL',
    quantity: units,
    line_total: centsToAmount(total)
  })
  totalRow.font = { bold: true }
  totalRow.getCell('line_total').numFmt = CURRENCY_FORMAT
  totalRow.getCell('quantity').alignment = { horizontal: 'right' }

  // Wide reports should still print on one page across.
  sheet.pageSetup = { fitToPage: true, fitToWidth: 1, fitToHeight: 0 }

  return workbook
}

/**
 * Writes the report workbook to `directory`, named for the range it covers.
 *
 * Written to a temporary name and renamed into place, for the same reason as the
 * full export: a crash mid-write must not leave a truncated .xlsx behind.
 */
export async function reportExcelToDirectory(
  items: ReportLine[],
  range: DateRange,
  directory: string,
  now: Date
): Promise<string> {
  const fileName = reportFileName(range, 'xlsx')
  const finalPath = join(directory, fileName)
  const tempPath = join(directory, `.${fileName}.tmp`)

  const workbook = buildReportWorkbook(items, range, now)

  try {
    await workbook.xlsx.writeFile(tempPath)
  } catch (error) {
    safeUnlink(tempPath)
    throw new Error(friendlyWriteError(error))
  }

  try {
    if (existsSync(finalPath)) safeUnlink(finalPath)
    renameSync(tempPath, finalPath)
  } catch (error) {
    safeUnlink(tempPath)
    throw new Error(friendlyWriteError(error))
  }

  return finalPath
}

function safeUnlink(path: string): void {
  try {
    unlinkSync(path)
  } catch {
    // Best effort. A leftover temp file is not worth failing the export over.
  }
}
