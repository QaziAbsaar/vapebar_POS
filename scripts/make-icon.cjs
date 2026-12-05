/**
 * Rasterises build/icon.svg to build/icon.png, the file electron-builder reads.
 *
 *   npm run icon
 *
 * Runs under Electron rather than a standalone SVG tool on purpose: Chromium is
 * already here, it renders the SVG exactly as the app would, and it needs no
 * system dependency that a contributor might not have. ImageMagick's built-in
 * SVG renderer, for one, mangles stroked paths like this one.
 *
 * The PNG is committed, so this only has to be run after editing the SVG.
 */

const { app, BrowserWindow } = require('electron')
const { readFileSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')

const root = join(__dirname, '..')
const svg = readFileSync(join(root, 'build', 'icon.svg'), 'utf8')

const page = `<!doctype html><html><head><meta charset="utf-8"><style>
  html, body { margin: 0; padding: 0; width: 1024px; height: 1024px; background: transparent; overflow: hidden; }
  svg { display: block; }
</style></head><body>${svg}</body></html>`

app.disableHardwareAcceleration()

app.whenReady().then(async () => {
  const window = new BrowserWindow({
    width: 1024,
    height: 1024,
    show: false,
    frame: false,
    // The rounded corners are the tile's own, so the canvas behind it has to be
    // transparent or the corners come out white.
    transparent: true,
    backgroundColor: '#00000000',
    useContentSize: true
  })

  await window.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(page))
  // A hidden window still paints, just not on the first frame; capturing too
  // early writes an empty PNG.
  await new Promise((resolve) => setTimeout(resolve, 1500))

  const image = await window.capturePage()
  const { width, height } = image.getSize()
  writeFileSync(join(root, 'build', 'icon.png'), image.toPNG())
  console.log(`build/icon.png written ${width}x${height}`)
  app.exit(0)
})
