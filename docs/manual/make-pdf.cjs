// Renders both manuals to PDF:  npx electron docs/manual/make-pdf.cjs
const { app, BrowserWindow } = require('electron')
const { writeFileSync } = require('node:fs')
const { join } = require('node:path')
app.whenReady().then(async () => {
  const pages = [['manual.html', 'Vapebar-User-Manual.pdf', 'Vapebar manual'], ['manual-ur.html', 'Vapebar-User-Manual-Roman-Urdu.pdf', 'Vapebar manual']]
  for (const [src, out, label] of pages) {
    const w = new BrowserWindow({ show: false })
    await w.loadFile(join(__dirname, src))
    await new Promise((r) => setTimeout(r, 800))
    const pdf = await w.webContents.printToPDF({ pageSize: 'A4', printBackground: true, preferCSSPageSize: true, displayHeaderFooter: true,
      headerTemplate: '<span></span>',
      footerTemplate: `<div style="width:100%;font-size:8px;color:#8a7d94;text-align:center;font-family:sans-serif">${label} · page <span class="pageNumber"></span></div>` })
    writeFileSync(join(__dirname, '..', out), pdf)
    console.log('written', out, pdf.length)
  }
  app.quit()
})
