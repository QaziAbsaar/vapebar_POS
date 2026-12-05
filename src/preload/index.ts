import { contextBridge, ipcRenderer } from 'electron'
import type { VapebarApi } from '../shared/types'

/**
 * The entire renderer-visible surface. contextIsolation is on and nodeIntegration is
 * off, so this object is the only bridge to the main process.
 */
const api: VapebarApi = {
  listBrands: () => ipcRenderer.invoke('brands:list'),
  createBrand: (name) => ipcRenderer.invoke('brands:create', name),
  listProducts: () => ipcRenderer.invoke('products:list'),
  createProduct: (input) => ipcRenderer.invoke('products:create', input),
  updateProduct: (id, input) => ipcRenderer.invoke('products:update', id, input),
  adjustStock: (id, delta) => ipcRenderer.invoke('products:adjust-stock', id, delta),
  archiveProduct: (id) => ipcRenderer.invoke('products:archive', id),
  createSale: (input) => ipcRenderer.invoke('sales:create', input),
  listSales: (range) => ipcRenderer.invoke('sales:list', range),
  printReceipt: (saleId, tendered) => ipcRenderer.invoke('receipt:print', saleId, tendered),
  getSale: (id) => ipcRenderer.invoke('sales:get', id),
  createReturn: (input) => ipcRenderer.invoke('returns:create', input),
  printRefund: (id) => ipcRenderer.invoke('refund:print', id),
  dayClose: (date) => ipcRenderer.invoke('day-close:get', date),
  printDayClose: (date) => ipcRenderer.invoke('day-close:print', date),
  listPrinters: () => ipcRenderer.invoke('printer:list'),
  setReceiptPrinter: (name) => ipcRenderer.invoke('printer:set', name),
  testPrint: () => ipcRenderer.invoke('printer:test'),
  openReportWindow: () => ipcRenderer.invoke('report:open-window'),
  exportReportExcel: (range) => ipcRenderer.invoke('report:excel', range),
  exportReportPdf: (range) => ipcRenderer.invoke('report:pdf', range),
  backupStatus: () => ipcRenderer.invoke('backup:status'),
  backupNow: () => ipcRenderer.invoke('backup:run'),
  chooseBackupFolder: () => ipcRenderer.invoke('backup:choose-folder'),
  setBackupPassphrase: (passphrase) => ipcRenderer.invoke('backup:set-passphrase', passphrase),
  restoreFromBackup: () => ipcRenderer.invoke('backup:restore'),
  ledgerStatus: () => ipcRenderer.invoke('ledger:status')
}

contextBridge.exposeInMainWorld('api', api)
