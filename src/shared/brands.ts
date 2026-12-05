import type { Category } from './types'

/**
 * Brand names offered in the New item box, from what Pakistani vape shops stock.
 * All are added to the brand list on launch; more are added just by typing a new name.
 */
const HARDWARE = [
  'Vaporesso', 'Voopoo', 'GeekVape', 'Uwell', 'SMOK', 'Oxva', 'Lost Vape', 'Freemax',
  'Aspire', 'Innokin', 'Pava', 'Suorin', 'RELX', 'Minoa'
]
const DISPOSABLE = [
  'Tokyo', 'OXBAR', 'Elf Bar', 'Geek Bar', 'Lost Mary', 'Air Bar', 'IVG', 'UNO', 'Slugger',
  'Skipper', 'Al Fakher', 'Infinity', 'Hayati'
]
const ELIQUID = [
  'Tokyo', 'Dr Vapes', 'Nasty', 'Juice Head', 'Naked 100', 'VGOD', 'BLVK', 'Skwezed', 'Pod Salt',
  'Yezzi', 'Cloud Nurdz'
]

export const KNOWN_BRANDS = [...new Set([...DISPOSABLE, ...HARDWARE, ...ELIQUID])]

/** Brands that make this kind of item, listed first in the dropdown. */
export function brandsForKind(kind: Category): string[] {
  if (kind === 'device' || kind === 'pod' || kind === 'coil') return HARDWARE
  if (kind === 'e-liquid') return ELIQUID
  if (kind === 'disposable') return DISPOSABLE
  return []
}

/** Brand names that exist only for the app's own use, never offered in the dropdown. */
export const HIDDEN_BRANDS = ['Refill', 'Other']
