import { lineTotalCents } from '../../../shared/totals'
import { tracksStock, type Product } from '../../../shared/types'

/**
 * Cart rules for the till. Pure, tested under plain Node.
 * The cart only previews: the main process re-reads prices and stock when the sale is saved.
 */

export interface CartLine {
  product: Product
  quantity: number
}

/** Most units of a product one bill can hold: its stock, or no real limit for refills. */
export function maxUnits(product: Product): number {
  return tracksStock(product) ? product.stock : 999
}

/** Adds one unit, never past stock. Returns the cart unchanged when out of stock. */
export function addToCart(cart: CartLine[], product: Product): CartLine[] {
  const existing = cart.find((l) => l.product.id === product.id)
  const inCart = existing?.quantity ?? 0
  if (inCart >= maxUnits(product)) return cart
  if (existing) return cart.map((l) => (l === existing ? { ...l, quantity: l.quantity + 1 } : l))
  return [...cart, { product, quantity: 1 }]
}

/** Sets a line's quantity, clamped to 0..stock. Zero removes the line. */
export function setQuantity(cart: CartLine[], productId: number, quantity: number): CartLine[] {
  return cart
    .map((l) =>
      l.product.id === productId
        ? { ...l, quantity: Math.max(0, Math.min(Math.floor(quantity) || 0, maxUnits(l.product))) }
        : l
    )
    .filter((l) => l.quantity > 0)
}

export function cartSubtotal(cart: CartLine[]): number {
  return cart.reduce((sum, l) => sum + lineTotalCents(l.product.price, l.quantity), 0)
}

/** Product label for lists: "Tokyo Super Cool 6000 · Mango Ice 5%". */
export function productLabel(p: Product): string {
  const detail = [p.flavor, p.strength].filter(Boolean).join(' ')
  return detail ? `${p.name} · ${detail}` : p.name
}

/** Label with the brand, unless the name already starts with it ("Refill 3ml"). */
export function fullLabel(p: Product): string {
  // "Other" is where items saved without a brand go; it is not worth printing.
  return p.brand === 'Other' || p.name.toLowerCase().startsWith(p.brand.toLowerCase())
    ? productLabel(p)
    : `${p.brand} ${productLabel(p)}`
}

/**
 * What the scan box finds. A barcode scanner types the code and presses Enter, so an
 * exact barcode match wins; otherwise every word typed must appear in brand, name,
 * flavour or strength.
 */
export function searchProducts(products: Product[], query: string): Product[] {
  const q = query.trim().toLowerCase()
  if (!q) return []
  const byBarcode = products.filter((p) => p.barcode?.toLowerCase() === q)
  if (byBarcode.length) return byBarcode
  const words = q.split(/\s+/)
  return products.filter((p) => {
    const hay = `${p.brand} ${p.name} ${p.flavor ?? ''} ${p.strength ?? ''}`.toLowerCase()
    return words.every((w) => hay.includes(w))
  })
}
