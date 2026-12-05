import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import ExcelJS from 'exceljs'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  buildReportWorkbook,
  reportExcelToDirectory
} from '../src/main/reports/excel'
import type { ReportLine } from '../src/shared/types'

/** Old bill-shaped fixtures carry extra fields; the report reads only the ReportLine ones. */
type Item = ReportLine & Record<string, unknown>

let workDir: string

const NOW = new Date(2026, 8, 16, 14, 12, 0)
const RANGE = { from: '2026-06-05', to: '2026-09-15' }

function makeItem(overrides: Partial<Item> & Pick<Item, 'id' | 'item_name'>): Item {
  return {
    price: 100,
    quantity: 1,
    date_added: '2026-09-16',
    bill_image_path: null,
    created_at: '2026-09-16 12:00:00',
    ...overrides
  }
}

/**
 * Three rows chosen so a line total differs from its unit price: the grand total
 * is 163.50 (135.00 + 12.50 + 16.00), not the 65.50 a plain sum of prices gives.
 */
const ITEMS: Item[] = [
  makeItem({
    id: 1,
    item_name: 'Drill',
    price: 4500,
    quantity: 3,
    date_added: '2026-09-16',
    bill_image_path: 'a1b2.jpg'
  }),
  makeItem({
    id: 2,
    item_name: 'Hammer',
    price: 1250,
    quantity: 1,
    date_added: '2026-09-16',
    bill_image_path: null
  }),
  makeItem({
    id: 3,
    item_name: 'Wrench Set',
    price: 800,
    quantity: 2,
    date_added: '2026-09-02',
    bill_image_path: null
  })
]

/** As `roundTrip`, but for the date-range report workbook. */
async function roundTripReport(items: Item[]): Promise<ExcelJS.Workbook> {
  const buffer = await buildReportWorkbook(items, RANGE, NOW).xlsx.writeBuffer()
  const reloaded = new ExcelJS.Workbook()
  await reloaded.xlsx.load(buffer)
  return reloaded
}

beforeEach(() => {
  workDir = mkdtempSync(join(tmpdir(), 'billmgr-xlsx-'))
})

afterEach(() => {
  rmSync(workDir, { recursive: true, force: true })
})

describe('buildReportWorkbook', () => {
  /** Row 1 title, 2 range, 3 meta, 4 blank, 5 header, then one row per item, then the total. */
  const TOTAL_ROW = 5 + ITEMS.length + 1

  it('writes a single Report sheet', async () => {
    const workbook = await roundTripReport(ITEMS)
    expect(workbook.worksheets.map((sheet) => sheet.name)).toEqual(['Report'])
  })

  it('names the range at the top of the document', async () => {
    const sheet = (await roundTripReport(ITEMS)).getWorksheet('Report')!

    expect(String(sheet.getRow(1).getCell(2).value)).toContain('Vapebar')
    expect(sheet.getRow(2).getCell(2).value).toBe('05 Jun 2026 to 15 Sep 2026')
  })

  it('labels the columns', async () => {
    const sheet = (await roundTripReport(ITEMS)).getWorksheet('Report')!

    expect(sheet.getRow(5).values).toEqual([
      undefined,
      'Date',
      'Item',
      'Qty',
      'Unit price',
      'Total'
    ])
    expect(sheet.getRow(5).font?.bold).toBe(true)
  })

  it('writes one row per item, with the multiplied total', async () => {
    const sheet = (await roundTripReport(ITEMS)).getWorksheet('Report')!

    expect(sheet.getRow(6).getCell(2).value).toBe('Drill')
    expect(sheet.getRow(6).getCell(3).value).toBe(3)
    expect(sheet.getRow(6).getCell(4).value).toBe(45)
    expect(sheet.getRow(6).getCell(5).value).toBe(135)

    expect(sheet.getRow(8).getCell(2).value).toBe('Wrench Set')
    expect(sheet.getRow(8).getCell(5).value).toBe(16)
  })

  it('totals the units and the line totals', async () => {
    const sheet = (await roundTripReport(ITEMS)).getWorksheet('Report')!

    expect(sheet.getRow(TOTAL_ROW).getCell(2).value).toBe('TOTAL')
    expect(sheet.getRow(TOTAL_ROW).getCell(3).value).toBe(6)
    expect(sheet.getRow(TOTAL_ROW).getCell(5).value).toBe(163.5)
    expect(sheet.getRow(TOTAL_ROW).getCell(5).numFmt).toBe('"Rs "#,##0.00')
  })

  it('still writes a zero total for a range with nothing in it', async () => {
    const sheet = (await roundTripReport([])).getWorksheet('Report')!

    expect(sheet.getRow(3).getCell(2).value).toContain('0 rows')
    expect(sheet.getRow(6).getCell(2).value).toBe('TOTAL')
    expect(sheet.getRow(6).getCell(3).value).toBe(0)
    expect(sheet.getRow(6).getCell(5).value).toBe(0)
  })

  it('fits the sheet to one page across when printed', async () => {
    const sheet = (await roundTripReport(ITEMS)).getWorksheet('Report')!
    expect(sheet.pageSetup).toMatchObject({ fitToPage: true, fitToWidth: 1 })
  })
})

describe('reportExcelToDirectory', () => {
  it('names the file after the range', async () => {
    const path = await reportExcelToDirectory(ITEMS, RANGE, workDir, NOW)

    expect(path).toBe(join(workDir, 'report-2026-06-05_to_2026-09-15.xlsx'))
    expect(existsSync(path)).toBe(true)
  })

  it('writes a readable workbook', async () => {
    const path = await reportExcelToDirectory(ITEMS, RANGE, workDir, NOW)

    const workbook = new ExcelJS.Workbook()
    await workbook.xlsx.readFile(path)
    expect(workbook.getWorksheet('Report')!.getRow(6).getCell(2).value).toBe('Drill')
  })

  it('leaves no temporary file behind', async () => {
    await reportExcelToDirectory(ITEMS, RANGE, workDir, NOW)

    expect(readdirSync(workDir).filter((name) => name.endsWith('.tmp'))).toEqual([])
  })

  it('reports a readable error when the destination cannot be written', async () => {
    await expect(
      reportExcelToDirectory(ITEMS, RANGE, join(workDir, 'no-such-directory'), NOW)
    ).rejects.toThrow(/Could not create the spreadsheet/)
  })
})

