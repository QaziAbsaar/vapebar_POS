import type { VapebarApi } from '../shared/types'

declare global {
  interface Window {
    api: VapebarApi
  }
}

export {}
