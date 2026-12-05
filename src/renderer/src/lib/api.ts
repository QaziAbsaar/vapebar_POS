import type { VapebarApi } from '../../../shared/types'

/**
 * Typed wrapper over the preload bridge.
 *
 * Electron prefixes IPC rejections with "Error invoking remote method 'x': Error: ".
 * That prefix is stripped here so components can show the main process's own
 * user-facing sentence verbatim in a toast.
 */

function extractMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error)
  const marker = raw.lastIndexOf('Error: ')
  const message = marker >= 0 ? raw.slice(marker + 'Error: '.length) : raw
  return message.trim() || 'Something went wrong. Please try again.'
}

function bridge(): VapebarApi {
  if (typeof window === 'undefined' || !window.api) {
    throw new Error('The application backend is not available.')
  }
  return window.api
}

/** Every bridge method, with rejections reworded for a toast. */
export const api = new Proxy({} as VapebarApi, {
  get:
    (_target, method: keyof VapebarApi) =>
    async (...args: unknown[]) => {
      try {
        return await (bridge()[method] as (...a: unknown[]) => Promise<unknown>)(...args)
      } catch (error) {
        throw new Error(extractMessage(error))
      }
    }
})
