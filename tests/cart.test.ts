import { describe, expect, it } from 'vitest'
import { addToCart, cartSubtotal, fullLabel, searchProducts, setQuantity } from '../src/renderer/src/lib/cart'
import type { Product } from '../src/shared/types'

function product(id: number, over: Partial<Product> = {}): Product {
  return {
    id, brand_id: 1, brand: 'Tokyo', category: 'disposable', name: 'Super Cool 6000',
    flavor: 'Mango Ice', strength: '5%', puffs: 6000, volume_ml: null, barcode: `690000${id}`,
    cost: 0, price: 350000, stock: 2, active: 1, created_at: '', ...over
  }
}

describe('cart', () => {
  it('adds units up to stock and no further', () => {
    const p = product(1)
    let cart = addToCart([], p)
    cart = addToCart(cart, p)
    expect(addToCart(cart, p)).toBe(cart)
    expect(cartSubtotal(cart)).toBe(700000)
  })

  it('clamps quantity to stock and removes at zero', () => {
    const cart = addToCart([], product(1))
    expect(setQuantity(cart, 1, 9)[0]!.quantity).toBe(2)
    expect(setQuantity(cart, 1, 0)).toEqual([])
  })

  it('finds exact barcode first, else matches every word', () => {
    const list = [product(1), product(2, { brand: 'OXBAR', name: 'G8000', flavor: 'Grape' })]
    expect(searchProducts(list, '6900001').map((p) => p.id)).toEqual([1])
    expect(searchProducts(list, 'oxbar grape').map((p) => p.id)).toEqual([2])
    expect(searchProducts(list, '   ')).toEqual([])
  })
  it('does not cap refills by stock', () => {
    const refill = product(9, { category: 'refill', stock: 0 })
    const cart = addToCart(addToCart([], refill), refill)
    expect(cart[0]!.quantity).toBe(2)
    expect(setQuantity(cart, 9, 5)[0]!.quantity).toBe(5)
  })
  it('leaves the placeholder brand off labels', () => {
    expect(fullLabel(product(1, { brand: 'Other', name: 'Coil 0.8', flavor: null, strength: null }))).toBe('Coil 0.8')
    expect(fullLabel(product(1, { flavor: null, strength: null }))).toBe('Tokyo Super Cool 6000')
  })
})
