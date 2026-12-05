/**
 * Types shared across the main, preload, and renderer processes.
 * Kept free of runtime imports so every process can import it.
 */

import type { DateRange } from './report'

/** Item types, in the words the shop uses. */
export const CATEGORIES = [
  'disposable',
  /** Pod kits and mods: the device itself. */
  'device',
  /** Replacement pods and cartridges. */
  'pod',
  'coil',
  'e-liquid',
  'accessory',
  /** Pod refill from the shop's bottles, sold by size. No flavour, no stock count. */
  'refill'
] as const
export type Category = (typeof CATEGORIES)[number]

export const CATEGORY_LABEL: Record<Category, string> = {
  disposable: 'Disposable',
  device: 'Device',
  pod: 'Pod',
  coil: 'Coil',
  'e-liquid': 'E-liquid',
  accessory: 'Other',
  refill: 'Refill'
}

/** Refills are poured from open bottles, so they have no stock count to check or lower. */
export function tracksStock(p: { category: Category }): boolean {
  return p.category !== 'refill'
}

export interface Brand {
  id: number
  name: string
}

/**
 * One sellable SKU. Each flavour and strength is its own row, so stock is counted per
 * thing on the shelf; the UI groups rows by brand and name.
 */
export interface Product {
  id: number
  brand_id: number
  /** Joined from `brands`, for display. */
  brand: string
  category: Category
  /** Model name, e.g. "Tokyo Super Cool 6000". */
  name: string
  flavor: string | null
  /** As printed on the box: "50mg", "5%", "3mg". */
  strength: string | null
  puffs: number | null
  volume_ml: number | null
  barcode: string | null
  /** Purchase price of one unit, in cents. */
  cost: number
  /** Selling price of one unit, in cents. */
  price: number
  stock: number
  /** 0 once archived. Archived products stay so past sales still resolve. */
  active: 0 | 1
  created_at: string
}

export type ProductInput = Omit<Product, 'id' | 'brand' | 'active' | 'created_at'>

/** Receipt printer setting meaning "save receipts as PDF and open them" instead of printing. */
export const PDF_PRINTER = '__pdf__'

/** Online covers card, bank transfer, JazzCash and Easypaisa. */
export type PaymentMethod = 'cash' | 'online'

/** What the till sends. Prices are NOT sent: the main process reads them from the database. */
export interface SaleInput {
  lines: { product_id: number; quantity: number }[]
  /** Whole-sale discount, in cents. */
  discount: number
  payment: PaymentMethod
  note: string | null
}

export interface SaleLine {
  product_id: number
  /** Snapshot of the product's display name at the time of sale. */
  item_name: string
  /** Unit price at the time of sale, in cents. */
  price: number
  quantity: number
}

/** A line as stored, with how many units have been returned so far. */
export interface SoldLine extends SaleLine {
  id: number
  returned: number
}

export interface Sale {
  id: number
  /** ISO calendar date, 'YYYY-MM-DD', local time. */
  sale_date: string
  created_at: string
  subtotal: number
  discount: number
  total: number
  payment: PaymentMethod
  note: string | null
  lines: SoldLine[]
  /** Money already refunded against this sale, in cents. */
  refunded: number
}

/** Items brought back against one sale. The refund goes out the way the sale was paid. */
export interface ReturnInput {
  sale_id: number
  /** `id` is a SoldLine id. */
  lines: { id: number; quantity: number }[]
  reason: string | null
}

export interface SaleReturn {
  id: number
  sale_id: number
  return_date: string
  created_at: string
  /** Refunded to the customer, in cents. Discount is shared out in proportion. */
  amount: number
  payment: PaymentMethod
  reason: string | null
  lines: SaleLine[]
}

/** End-of-day totals for one date. All money in cents. */
export interface DayClose {
  date: string
  sales: number
  /** Before discount. */
  gross: number
  discounts: number
  /** Taken in, by how it was paid. */
  takings: Record<PaymentMethod, number>
  refunds: Record<PaymentMethod, number>
  returns: number
  /** Cash that should be in the drawer from today's trade: cash taken minus cash refunded. */
  cashExpected: number
}

/** One sold line, shaped for the Excel and PDF reports. */
export interface ReportLine {
  date_added: string
  item_name: string
  price: number
  quantity: number
}

/**
 * Export outcome. Errors travel as values rather than as rejections because
 * Electron serializes thrown errors across the context bridge poorly, dropping
 * the message the user actually needs to read.
 */
export type ExportResult = { path: string } | { error: string }

/** Outcome of a backup or restore. Errors travel as values, as with ExportResult. */
export type BackupResult = { path: string } | { error: string }

export interface BackupStatus {
  /** True when this machine had no database before this launch. */
  firstRun: boolean
  backupDir: string | null
  lastBackupAt: string | null
  backupCount: number
  hasPassphrase: boolean
  lastError: string | null
}

/**
 * Why the ledger could not be opened at all.
 *
 * Kept apart rather than collapsed into one "cannot open" path, because they mean different things
 * and want different words. `missing` and `unreadable` are the two `LedgerUnopenableError`
 * distinguishes — a machine that never had the key, against one that has it and cannot unwrap it.
 * `no-keystore` is a machine whose operating-system keystore cannot protect a key at all, where
 * nothing has been encrypted yet and nothing is at risk.
 *
 * `failed` is the rest: a step of startup that failed for its own reason, where no sentence this
 * app already has is true. It exists so that a failure with nothing to do with keys — a disk that
 * will not take the migration, a directory that will not be made — is not reported as a missing
 * key, which would be a plain falsehood on the screen the office has to act from.
 */
export type LedgerRefusalReason = 'no-keystore' | 'missing' | 'unreadable' | 'failed'

export interface LedgerRefusal {
  reason: LedgerRefusalReason
  /**
   * A sentence ready to show the office.
   *
   * Carried alongside the reason rather than derived from it on the screen, so the one refusal
   * whose text comes from somewhere else — the keystore's own explanation, or the failure behind
   * `failed` — still arrives. A screen may word `missing` and `unreadable` itself and fall back to
   * this; `no-keystore` and `failed` have no other source and are meant to be shown as written.
   */
  message: string
}

/**
 * The ledger's encryption, as the renderer reads it through `window.api.ledgerStatus()`.
 *
 * `state` is what a screen keys off, never any message text: `refused` is the ledger this machine
 * cannot open, and `ready` is every ordinary launch.
 */
export interface LedgerStatus {
  state: 'ready' | 'refused'
  /** Non-null exactly when `state` is `'refused'`. */
  refusal: LedgerRefusal | null
  /**
   * The ledger's encryption at rest, for the backup card.
   *
   * `insecure` is the keystore hatch: the file is encrypted, but under the fallback key Electron
   * uses when `safeStorage` cannot protect anything, so any process on this machine can unwrap it
   * and the card must not present the ledger as protected. `plaintext` is a ledger the migration
   * did not reach.
   */
  encryption: 'encrypted' | 'insecure' | 'plaintext'
}

/** The complete surface exposed on `window.api` by the preload script. */
export interface VapebarApi {
  listBrands(): Promise<Brand[]>
  createBrand(name: string): Promise<Brand>
  listProducts(): Promise<Product[]>
  createProduct(input: ProductInput): Promise<Product>
  updateProduct(id: number, input: ProductInput): Promise<Product>
  /** Adds (or with a negative number removes) units, e.g. when a delivery arrives. */
  adjustStock(id: number, delta: number): Promise<Product>
  archiveProduct(id: number): Promise<{ ok: true }>
  createSale(input: SaleInput): Promise<Sale>
  listSales(range: DateRange): Promise<Sale[]>
  /** Prints a sale's receipt. `tendered` is cash handed over, in cents, to show change. */
  printReceipt(saleId: number, tendered: number | null): Promise<ExportResult>
  getSale(id: number): Promise<Sale | null>
  createReturn(input: ReturnInput): Promise<SaleReturn>
  printRefund(returnId: number): Promise<ExportResult>
  dayClose(date: string): Promise<DayClose>
  printDayClose(date: string): Promise<ExportResult>
  /** Printers this machine knows, and the one receipts go to (null = system default). */
  listPrinters(): Promise<{ printers: { name: string; displayName: string; isDefault: boolean }[]; selected: string | null }>
  setReceiptPrinter(name: string | null): Promise<{ ok: true }>
  testPrint(): Promise<ExportResult>
  /** Opens the report window, or brings it forward. */
  openReportWindow(): Promise<{ ok: true }>
  /** Writes a sales report covering `range`, inclusive, to the Desktop. */
  exportReportExcel(range: DateRange): Promise<ExportResult>
  exportReportPdf(range: DateRange): Promise<ExportResult>
  backupStatus(): Promise<BackupStatus>
  backupNow(): Promise<BackupResult>
  chooseBackupFolder(): Promise<string | null>
  setBackupPassphrase(passphrase: string): Promise<{ ok: true }>
  restoreFromBackup(): Promise<BackupResult | { cancelled: true }>
  ledgerStatus(): Promise<LedgerStatus>
}
