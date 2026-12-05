import { todayIso } from '../../shared/dates'
import { KNOWN_BRANDS } from '../../shared/brands'
import { lineTotalCents, refundCents } from '../../shared/totals'
import {
  CATEGORIES,
  type Brand,
  type DayClose,
  type ReturnInput,
  type SaleReturn,
  type SoldLine,
  type PaymentMethod,
  type Product,
  type ProductInput,
  type ReportLine,
  type Sale,
  type SaleInput,
  type SaleLine,
  tracksStock
} from '../../shared/types'
import type { DateRange } from '../../shared/report'
import type { Ledger } from '../core/connection'

/**
 * The shop's data: brands, products (one row per SKU), sales and their lines.
 *
 * Money is integer cents throughout, as in the old bill manager. A sale's prices are
 * read from the database inside the transaction, never trusted from the till, and stock
 * is decremented in the same transaction so two quick sales cannot oversell.
 */

const SCHEMA = `
CREATE TABLE IF NOT EXISTS brands (
  id   INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE
);
CREATE TABLE IF NOT EXISTS products (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  brand_id   INTEGER NOT NULL REFERENCES brands(id),
  category   TEXT    NOT NULL,
  name       TEXT    NOT NULL,
  flavor     TEXT,
  strength   TEXT,
  puffs      INTEGER,
  volume_ml  INTEGER,
  barcode    TEXT UNIQUE,
  cost       INTEGER NOT NULL DEFAULT 0 CHECK (cost >= 0),
  price      INTEGER NOT NULL CHECK (price >= 0),
  stock      INTEGER NOT NULL DEFAULT 0 CHECK (stock >= 0),
  active     INTEGER NOT NULL DEFAULT 1,
  created_at TEXT    NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS sales (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  sale_date  TEXT    NOT NULL,
  created_at TEXT    NOT NULL DEFAULT (datetime('now')),
  subtotal   INTEGER NOT NULL,
  discount   INTEGER NOT NULL DEFAULT 0,
  total      INTEGER NOT NULL,
  payment    TEXT    NOT NULL,
  note       TEXT
);
CREATE TABLE IF NOT EXISTS sale_items (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  sale_id    INTEGER NOT NULL REFERENCES sales(id),
  product_id INTEGER NOT NULL REFERENCES products(id),
  item_name  TEXT    NOT NULL,
  price      INTEGER NOT NULL,
  quantity   INTEGER NOT NULL CHECK (quantity > 0)
);
CREATE TABLE IF NOT EXISTS returns (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  sale_id     INTEGER NOT NULL REFERENCES sales(id),
  return_date TEXT    NOT NULL,
  created_at  TEXT    NOT NULL,
  amount      INTEGER NOT NULL CHECK (amount >= 0),
  payment     TEXT    NOT NULL,
  reason      TEXT
);
CREATE TABLE IF NOT EXISTS return_items (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  return_id    INTEGER NOT NULL REFERENCES returns(id),
  sale_item_id INTEGER NOT NULL REFERENCES sale_items(id),
  quantity     INTEGER NOT NULL CHECK (quantity > 0)
);
CREATE INDEX IF NOT EXISTS idx_sales_date ON sales(sale_date);
CREATE INDEX IF NOT EXISTS idx_returns_date ON returns(return_date);
CREATE INDEX IF NOT EXISTS idx_returns_sale ON returns(sale_id);
CREATE INDEX IF NOT EXISTS idx_sale_items_sale ON sale_items(sale_id);
`

/** Brands the shop mostly carries. Seeded once; more are added from the UI. */
const SEED_BRANDS = ['Tokyo', 'OXBAR', 'Refill']

/** Refill sizes offered at the counter. Seeded at Rs 0: the shop sets prices on the Stock tab. */
const SEED_REFILLS = [
  { name: 'Refill 2.5ml' },
  { name: 'Refill 3ml' },
  { name: 'Refill 5ml' }
]

const PAYMENTS: readonly PaymentMethod[] = ['cash', 'online']
const MAX_CENTS = 1_000_000_000
const MAX_QTY = 100_000

function text(value: unknown, field: string, required: boolean, max = 120): string | null {
  const s = typeof value === 'string' ? value.trim() : ''
  if (!s) {
    if (required) throw new Error(`Please enter ${field}.`)
    return null
  }
  if (s.length > max) throw new Error(`${field} is too long.`)
  return s
}

function int(value: unknown, field: string, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${field} is not valid.`)
  }
  return value
}

function optionalInt(value: unknown, field: string): number | null {
  return value === null || value === undefined ? null : int(value, field, 0, MAX_QTY)
}

export function validateProduct(input: ProductInput): ProductInput {
  if (!CATEGORIES.includes(input?.category)) throw new Error('Please pick what kind of item this is.')
  return {
    brand_id: int(input.brand_id, 'Brand', 1, Number.MAX_SAFE_INTEGER),
    category: input.category,
    name: text(input.name, 'a product name', true)!,
    flavor: text(input.flavor, 'Flavour', false),
    strength: text(input.strength, 'Strength', false, 20),
    puffs: optionalInt(input.puffs, 'Puff count'),
    volume_ml: optionalInt(input.volume_ml, 'Volume'),
    barcode: text(input.barcode, 'Barcode', false, 64),
    cost: int(input.cost, 'Cost price', 0, MAX_CENTS),
    price: int(input.price, 'Selling price', 0, MAX_CENTS),
    stock: int(input.stock, 'Stock', 0, MAX_QTY)
  }
}

/** "Tokyo Super Cool 6000 — Mango Ice 5%" */
export function displayName(p: Pick<Product, 'brand' | 'name' | 'flavor' | 'strength'>): string {
  const detail = [p.flavor, p.strength].filter(Boolean).join(' ')
  const base =
    p.brand === 'Other' || p.name.toLowerCase().startsWith(p.brand.toLowerCase())
      ? p.name
      : `${p.brand} ${p.name}`
  return detail ? `${base} — ${detail}` : base
}

export interface PosStore {
  listBrands(): Brand[]
  createBrand(name: string): Brand
  listProducts(): Product[]
  getProduct(id: number): Product | null
  createProduct(input: ProductInput): Product
  updateProduct(id: number, input: ProductInput): Product
  adjustStock(id: number, delta: number): Product
  archiveProduct(id: number): void
  createSale(input: SaleInput, now?: Date): Sale
  createReturn(input: ReturnInput, now?: Date): SaleReturn
  getReturn(id: number): SaleReturn | null
  dayClose(date: string): DayClose
  getSale(id: number): Sale | null
  listSales(range: DateRange): Sale[]
  reportLines(range: DateRange): ReportLine[]
}

export function openPosStore(ledger: Ledger): PosStore {
  const db = ledger.raw
  db.exec(SCHEMA)
  // Earlier type names, renamed to the shop's words. Safe to run every launch.
  db.exec(`UPDATE products SET category = CASE category
             WHEN 'pod-kit' THEN 'device' WHEN 'pod-coil' THEN 'coil'
             WHEN 'freebase' THEN 'e-liquid' WHEN 'salt-nic' THEN 'e-liquid' ELSE category END
           WHERE category IN ('pod-kit', 'pod-coil', 'freebase', 'salt-nic')`)

  const insertBrand = db.prepare('INSERT OR IGNORE INTO brands (name) VALUES (?)')
  const freshDatabase =
    (db.prepare('SELECT COUNT(*) AS n FROM brands').get() as { n: number }).n === 0

  const productSql = `SELECT p.*, b.name AS brand FROM products p JOIN brands b ON b.id = p.brand_id`
  const selectProducts = db.prepare(`${productSql} WHERE p.active = 1 ORDER BY b.name, p.name, p.flavor`)
  const selectProduct = db.prepare(`${productSql} WHERE p.id = ?`)
  const insertProduct = db.prepare(`
    INSERT INTO products (brand_id, category, name, flavor, strength, puffs, volume_ml, barcode, cost, price, stock)
    VALUES (@brand_id, @category, @name, @flavor, @strength, @puffs, @volume_ml, @barcode, @cost, @price, @stock)`)
  const updateProductRow = db.prepare(`
    UPDATE products SET brand_id=@brand_id, category=@category, name=@name, flavor=@flavor,
      strength=@strength, puffs=@puffs, volume_ml=@volume_ml, barcode=@barcode, cost=@cost,
      price=@price, stock=@stock
    WHERE id=@id`)
  const changeStock = db.prepare('UPDATE products SET stock = stock + ? WHERE id = ? AND stock + ? >= 0')

  // Every launch, so names added to the list later reach shops that already exist.
  // Names are unique ignoring case, so this never duplicates one the shop typed itself.
  db.transaction(() => KNOWN_BRANDS.forEach((name) => insertBrand.run(name)))()

  if (freshDatabase) {
    db.transaction(() => {
      for (const name of SEED_BRANDS) insertBrand.run(name)
      const refillBrand = (db.prepare('SELECT id FROM brands WHERE name = ?').get('Refill') as { id: number }).id
      for (const r of SEED_REFILLS) {
        insertProduct.run({
          brand_id: refillBrand, category: 'refill', name: r.name, flavor: null, strength: null,
          puffs: null, volume_ml: null, barcode: null, cost: 0, price: 0, stock: 0
        })
      }
    })()
  }
  const insertSale = db.prepare(`
    INSERT INTO sales (sale_date, created_at, subtotal, discount, total, payment, note)
    VALUES (@sale_date, @created_at, @subtotal, @discount, @total, @payment, @note)`)
  const insertLine = db.prepare(`
    INSERT INTO sale_items (sale_id, product_id, item_name, price, quantity)
    VALUES (@sale_id, @product_id, @item_name, @price, @quantity)`)
  const selectSales = db.prepare(
    'SELECT * FROM sales WHERE sale_date BETWEEN ? AND ? ORDER BY id DESC'
  )
  const selectLines = db.prepare(`
    SELECT i.id, i.product_id, i.item_name, i.price, i.quantity,
           COALESCE((SELECT SUM(r.quantity) FROM return_items r WHERE r.sale_item_id = i.id), 0) AS returned
      FROM sale_items i WHERE i.sale_id = ? ORDER BY i.id`)
  const selectRefunded = db.prepare('SELECT COALESCE(SUM(amount), 0) AS n FROM returns WHERE sale_id = ?')
  // Returns appear as negative quantities on the day they happened, so a report's
  // totals are net of them.
  const selectReport = db.prepare(`
    SELECT date_added, item_name, price, quantity FROM (
      SELECT s.sale_date AS date_added, i.item_name, i.price, i.quantity, s.created_at AS at, i.id AS k
        FROM sale_items i JOIN sales s ON s.id = i.sale_id
       WHERE s.sale_date BETWEEN @from AND @to
      UNION ALL
      SELECT r.return_date, 'Return: ' || i.item_name, i.price, -ri.quantity, r.created_at, ri.id
        FROM return_items ri JOIN returns r ON r.id = ri.return_id JOIN sale_items i ON i.id = ri.sale_item_id
       WHERE r.return_date BETWEEN @from AND @to
    ) ORDER BY date_added DESC, at DESC, k DESC`)

  const requireProduct = (id: number): Product => {
    const row = selectProduct.get(id) as Product | undefined
    if (!row) throw new Error('That product no longer exists.')
    return row
  }

  // Card and bank sales from before "online" existed read back as online.
  const asPayment = (p: string): PaymentMethod => (p === 'cash' ? 'cash' : 'online')

  const withSaleLines = (sale: Omit<Sale, 'lines' | 'refunded'>): Sale => ({
    ...sale,
    payment: asPayment(sale.payment),
    lines: selectLines.all(sale.id) as SoldLine[],
    refunded: (selectRefunded.get(sale.id) as { n: number }).n
  })

  const localStamp = (now: Date): string =>
    `${todayIso(now)} ${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`

  const getReturn = (id: number): SaleReturn | null => {
    const row = db.prepare('SELECT * FROM returns WHERE id = ?').get(id) as Omit<SaleReturn, 'lines'> | undefined
    if (!row) return null
    const lines = db
      .prepare(`SELECT i.product_id, i.item_name, i.price, ri.quantity
                  FROM return_items ri JOIN sale_items i ON i.id = ri.sale_item_id
                 WHERE ri.return_id = ? ORDER BY ri.id`)
      .all(id) as SaleLine[]
    return { ...row, payment: asPayment(row.payment), lines }
  }

  const returnTx = db.transaction((input: ReturnInput, now: Date): SaleReturn => {
    const row = db.prepare('SELECT * FROM sales WHERE id = ?').get(
      int(input?.sale_id, 'Receipt number', 1, Number.MAX_SAFE_INTEGER)
    ) as Omit<Sale, 'lines' | 'refunded'> | undefined
    if (!row) throw new Error('No sale with that receipt number.')
    const sale = withSaleLines(row)

    const wanted = (Array.isArray(input.lines) ? input.lines : []).filter((l) => l?.quantity !== 0)
    if (wanted.length === 0) throw new Error('Pick at least one item to return.')

    let value = 0
    const picked = wanted.map((l) => {
      const line = sale.lines.find((sl) => sl.id === l.id)
      if (!line) throw new Error('That item is not on this receipt.')
      const left = line.quantity - line.returned
      const quantity = int(l.quantity, 'Return quantity', 1, MAX_QTY)
      if (quantity > left) throw new Error(`Only ${left} of ${line.item_name} can still be returned.`)
      value += lineTotalCents(line.price, quantity)
      return { line, quantity }
    })

    // The discount is shared out in proportion, so returning everything refunds exactly
    // what was paid; the last return takes whatever rounding left over.
    const returnsAll = sale.lines.every((sl) => {
      const p = picked.find((x) => x.line.id === sl.id)
      return sl.quantity - sl.returned === (p?.quantity ?? 0)
    })
    const amount = refundCents(value, sale, returnsAll)

    const info = db
      .prepare(`INSERT INTO returns (sale_id, return_date, created_at, amount, payment, reason)
                VALUES (?, ?, ?, ?, ?, ?)`)
      .run(sale.id, todayIso(now), localStamp(now), amount, sale.payment, text(input.reason, 'Reason', false, 300))
    const returnId = Number(info.lastInsertRowid)
    const insertReturnLine = db.prepare(
      'INSERT INTO return_items (return_id, sale_item_id, quantity) VALUES (?, ?, ?)'
    )
    for (const { line, quantity } of picked) {
      insertReturnLine.run(returnId, line.id, quantity)
      // Goes back on the shelf. Refills have nothing to put back.
      const product = selectProduct.get(line.product_id) as Product | undefined
      if (product && tracksStock(product)) changeStock.run(quantity, product.id, quantity)
    }
    return getReturn(returnId)!
  })

  const saleTx = db.transaction((input: SaleInput, now: Date): Sale => {
    if (!Array.isArray(input?.lines) || input.lines.length === 0) {
      throw new Error('The cart is empty.')
    }
    if (!PAYMENTS.includes(input.payment)) throw new Error('Please pick a payment method.')

    const lines: SaleLine[] = input.lines.map((line) => {
      const product = requireProduct(int(line?.product_id, 'Product', 1, Number.MAX_SAFE_INTEGER))
      const quantity = int(line.quantity, 'Quantity', 1, MAX_QTY)
      if (!product.active) throw new Error(`${displayName(product)} is no longer sold.`)
      if (!tracksStock(product)) {
        if (product.price === 0) throw new Error(`Set a price for ${displayName(product)} on the Stock tab first.`)
      } else if (changeStock.run(-quantity, product.id, -quantity).changes === 0) {
        throw new Error(`Only ${product.stock} left of ${displayName(product)}.`)
      }
      return { product_id: product.id, item_name: displayName(product), price: product.price, quantity }
    })

    const subtotal = lines.reduce((sum, l) => sum + lineTotalCents(l.price, l.quantity), 0)
    const discount = int(input.discount ?? 0, 'Discount', 0, subtotal)
    const info = insertSale.run({
      sale_date: todayIso(now),
      // Local wall-clock time, as printed on the receipt. SQLite's datetime('now') is UTC.
      created_at: localStamp(now),
      subtotal,
      discount,
      total: subtotal - discount,
      payment: input.payment,
      note: text(input.note, 'Note', false, 500)
    })
    const saleId = Number(info.lastInsertRowid)
    for (const line of lines) insertLine.run({ ...line, sale_id: saleId })

    return withSaleLines(db.prepare('SELECT * FROM sales WHERE id = ?').get(saleId) as Omit<Sale, 'lines' | 'refunded'>)
  })

  return {
    listBrands: () => db.prepare('SELECT * FROM brands ORDER BY name').all() as Brand[],
    createBrand(name) {
      const clean = text(name, 'a brand name', true, 60)!
      insertBrand.run(clean)
      return db.prepare('SELECT * FROM brands WHERE name = ?').get(clean) as Brand
    },
    listProducts: () => selectProducts.all() as Product[],
    getProduct: (id) => (selectProduct.get(id) as Product | undefined) ?? null,
    createProduct(input) {
      const info = insertProduct.run(validateProduct(input))
      return requireProduct(Number(info.lastInsertRowid))
    },
    updateProduct(id, input) {
      if (updateProductRow.run({ ...validateProduct(input), id }).changes === 0) {
        throw new Error('That product no longer exists.')
      }
      return requireProduct(id)
    },
    adjustStock(id, delta) {
      const d = int(delta, 'Stock change', -MAX_QTY, MAX_QTY)
      if (!tracksStock(requireProduct(id))) throw new Error('Refills have no stock count.')
      if (changeStock.run(d, id, d).changes === 0) {
        throw new Error('Stock cannot go below zero.')
      }
      return requireProduct(id)
    },
    archiveProduct(id) {
      db.prepare('UPDATE products SET active = 0 WHERE id = ?').run(id)
    },
    createSale: (input, now = new Date()) => saleTx(input, now),
    getSale(id) {
      const row = db.prepare('SELECT * FROM sales WHERE id = ?').get(id) as Omit<Sale, 'lines' | 'refunded'> | undefined
      return row ? withSaleLines(row) : null
    },
    listSales: (range) =>
      (selectSales.all(range.from, range.to) as Omit<Sale, 'lines' | 'refunded'>[]).map(withSaleLines),
    createReturn: (input, now = new Date()) => returnTx(input, now),
    getReturn,
    dayClose(date) {
      const zero = (): Record<PaymentMethod, number> => ({ cash: 0, online: 0 })
      const takings = zero()
      const refunds = zero()
      const sums = db
        .prepare(`SELECT COUNT(*) AS sales, COALESCE(SUM(subtotal), 0) AS gross,
                         COALESCE(SUM(discount), 0) AS discounts FROM sales WHERE sale_date = ?`)
        .get(date) as { sales: number; gross: number; discounts: number }
      for (const r of db
        .prepare("SELECT CASE payment WHEN 'cash' THEN 'cash' ELSE 'online' END AS payment, SUM(total) AS n FROM sales WHERE sale_date = ? GROUP BY 1")
        .all(date) as { payment: PaymentMethod; n: number }[]) takings[r.payment] = r.n
      let returns = 0
      for (const r of db
        .prepare("SELECT CASE payment WHEN 'cash' THEN 'cash' ELSE 'online' END AS payment, SUM(amount) AS n, COUNT(*) AS c FROM returns WHERE return_date = ? GROUP BY 1")
        .all(date) as { payment: PaymentMethod; n: number; c: number }[]) {
        refunds[r.payment] = r.n
        returns += r.c
      }
      return { date, ...sums, takings, refunds, returns, cashExpected: takings.cash - refunds.cash }
    },
    reportLines: (range) => selectReport.all({ from: range.from, to: range.to }) as ReportLine[]
  }
}
