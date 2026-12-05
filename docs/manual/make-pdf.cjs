// Renders manual.html to Vapebar-User-Manual.pdf:  npx electron docs/manual/make-pdf.cjs
const { app, BrowserWindow } = require('electron')
const { writeFileSync } = require('node:fs')
const { join } = require('node:path')
app.whenReady().then(async () => {
  const w = new BrowserWindow({ show: false })
  await w.loadFile(join(__dirname, 'manual.html'))
  await new Promise((r) => setTimeout(r, 800))
  const pdf = await w.webContents.printToPDF({ pageSize: 'A4', printBackground: true, preferCSSPageSize: true, displayHeaderFooter: true,
    headerTemplate: '<span></span>',
    footerTemplate: '<div style="width:100%;font-size:8px;color:#8a7d94;text-align:center;font-family:sans-serif">Vapebar manual · page <span class="pageNumber"></span></div>' })
  writeFileSync(join(__dirname, '..', 'Vapebar-User-Manual.pdf'), pdf)
  console.log('written', pdf.length)
  app.quit()
})
