import { app, BrowserWindow, safeStorage, shell } from 'electron'
import { existsSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import icon from '../../build/icon.png?asset'
import type { LedgerStatus } from '../shared/types'
import { readStatus, runBackup, shouldRunBackup, type BackupContext } from './backup/backup'
import { isPlaintextDatabase, openLedger, type Ledger } from './core/connection'
import { assertKeystoreUsable, createDbKeyStore, LedgerUnopenableError } from './core/db-key'
import { ensureBillsDir } from './core/images'
import { createPassphraseStore } from './core/passphrase'
import { asRefusal, refusalLine } from './core/refusal'
import { readSettings, writeSettings } from './core/settings'
import { registerIpcHandlers, registerLedgerStatusHandler, registerRestoreHandler } from './ipc'
import { openPosStore } from './pos/store'

/**
 * Application entry point.
 *
 * This is the only module that calls `app.getPath`. It resolves every path the
 * rest of the main process needs and hands them down, which keeps `db.ts`,
 * `connection.ts`, `pos/store.ts`, and `excel.ts` free of Electron imports and unit testable.
 */

/**
 * Must run before the first `app.getPath('userData')` call below.
 *
 * Without it an unpackaged run falls back to Electron's default app name and puts
 * the database in ~/.config/Electron — a different directory from the packaged
 * build, which electron-builder names after `productName`. Setting it explicitly
 * keeps development and production pointed at the same data.
 */
app.setName('Vapebar')

// Product photos, later. Kept now because backups already carry this folder.
const billsDir = join(app.getPath('userData'), 'images')
const dbPath = join(app.getPath('userData'), 'vapebar.db')
const dbKeyPath = join(app.getPath('userData'), 'db-key.bin')
const settingsPath = join(app.getPath('userData'), 'settings.json')
const passphrasePath = join(app.getPath('userData'), 'backup-key.bin')

/**
 * Opens the keystore hatch, on an unpackaged build only.
 *
 * Linux has no keyring here, so `safeStorage` has no encryption at all. The smoke harness needs to
 * reach the encrypted path, so it sets this; `app.isPackaged` is what keeps the shipped installer
 * from ever taking it, however the environment is set.
 *
 * The hatch has to be opened at the keystore itself, not merely at the check that refuses it.
 * Measured on this Linux host: with no keyring, `isEncryptionAvailable()` is false and
 * `encryptString` throws outright — "Encryption is not available" — with or without
 * `--password-store`, so this build has no silent fallback for `db-key.ts` to land on and its own
 * write refuses. `setUsePlainTextEncryption(true)` is that fallback asked for explicitly: it
 * switches the module to its hardcoded-key backend, which is stable across processes (verified by
 * writing a store in one and reading it in the next), so the harness reaches the encrypted path.
 * The key it wraps is protected by a password every copy of Electron ships, which is what
 * `ledgerStatus.encryption`'s `insecure` reports to the backup card rather than claiming otherwise.
 */
const allowInsecureKeystore = !app.isPackaged && process.env['VB_ALLOW_INSECURE_KEYSTORE'] === '1'

/**
 * What the renderer is told about the ledger's encryption.
 *
 * Mutated in place as startup proceeds rather than reassigned, so the getter registered before the
 * ledger is opened always reports the current answer.
 */
const ledgerStatus: LedgerStatus = {
  state: 'ready',
  refusal: null,
  encryption: 'plaintext'
}

let repo: Ledger | null = null
let mainWindow: BrowserWindow | null = null
let reportWindow: BrowserWindow | null = null

/**
 * Points a window at the renderer bundle.
 *
 * `hash` selects which page the bundle renders — the main entry reads it and
 * picks the component. In development the renderer is served from a URL, so the
 * hash has to be appended by hand rather than passed to `loadFile`.
 */
function loadRenderer(window: BrowserWindow, hash = ''): void {
  const devUrl = process.env['ELECTRON_RENDERER_URL']
  if (devUrl) {
    void window.loadURL(`${devUrl}${hash}`)
  } else {
    void window.loadFile(join(__dirname, '../renderer/index.html'), { hash: hash.replace(/^#/, '') })
  }
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 900,
    minHeight: 640,
    show: false,
    autoHideMenuBar: true,
    backgroundColor: '#1E1427',
    icon,
    title: 'Vapebar',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  })

  // Show only once painted, so the window never flashes an empty white frame.
  mainWindow.once('ready-to-show', () => mainWindow?.show())

  // Nothing in this app should ever open a second window or navigate away.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    void shell.openExternal(url)
    return { action: 'deny' }
  })

  loadRenderer(mainWindow)

  mainWindow.on('closed', () => {
    mainWindow = null
    // The report window has no meaning without the ledger it reports on, and
    // leaving it behind would strand the app with no way back to the main window.
    reportWindow?.close()
  })
}

/**
 * Opens the report window, or brings the existing one forward.
 *
 * Deliberately not a child of the main window: a child is always stacked above its
 * parent and minimises with it, which is the opposite of what a second workspace
 * should do. It is closed alongside the main window instead.
 */
function openReportWindow(): void {
  if (reportWindow && !reportWindow.isDestroyed()) {
    if (reportWindow.isMinimized()) reportWindow.restore()
    reportWindow.focus()
    return
  }

  reportWindow = new BrowserWindow({
    width: 560,
    height: 560,
    // 560 is the height at which the whole report card fits without scrolling.
    // Below it the Save buttons fall below the fold, so the floor is the point
    // where the card still fits rather than an arbitrary minimum.
    minWidth: 460,
    minHeight: 560,
    show: false,
    autoHideMenuBar: true,
    backgroundColor: '#1E1427',
    icon,
    title: 'Report — Vapebar',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  })

  reportWindow.once('ready-to-show', () => reportWindow?.show())

  reportWindow.webContents.setWindowOpenHandler(({ url }) => {
    void shell.openExternal(url)
    return { action: 'deny' }
  })

  loadRenderer(reportWindow, '#report')

  reportWindow.on('closed', () => {
    reportWindow = null
  })
}

/** How often a running app checks whether a backup is due. */
const BACKUP_CHECK_INTERVAL_MS = 60 * 60 * 1000

/**
 * Runs a backup when the last one is old enough, then keeps checking hourly.
 *
 * Deliberately not a plain nightly timer. Load shedding and an office that shuts the
 * host down at closing would both leave a permanent, invisible gap in the backup
 * history under a timer; checking for staleness on launch means a missed night is
 * caught the next time the app opens.
 */
function startBackupSchedule(backup: BackupContext): void {
  const attempt = async (): Promise<void> => {
    // The database connection is gone — closed by a restore that is about to relaunch, or by the
    // app quitting. This reads the module binding that `closeDatabase` nulls rather than any
    // local, and it is what makes the comment in `whenReady` true: without it the interval can
    // fire while the restore is awaiting its dialog, and would snapshot a connection that is gone.
    if (!repo) return

    try {
      const status = await readStatus(backup)
      if (!status.backupDir || !status.hasPassphrase) return
      if (!shouldRunBackup(status, new Date())) return

      await runBackup(backup)
      backup.lastError = null
    } catch (error) {
      backup.lastError = error instanceof Error ? error.message : String(error)
    }
  }

  void attempt()
  setInterval(() => void attempt(), BACKUP_CHECK_INTERVAL_MS)
}

// A second instance would open a second connection to the same SQLite file.
if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.focus()
  })

  app.whenReady().then(() => {
    // Must be read before the database is opened: opening it creates the file, so
    // afterwards there is no way to tell a fresh machine from an empty ledger.
    const firstRun = !existsSync(dbPath)

    // Read before the hatch below, because the hatch is what would otherwise answer it: this has to
    // say whether the platform can really protect a key, not whether this app asked for the
    // fallback. Only meaningful once the app has emitted `ready`, which is why it is not at module
    // scope.
    const realKeystore = safeStorage.isEncryptionAvailable()
    if (allowInsecureKeystore && !realKeystore) safeStorage.setUsePlainTextEncryption(true)

    const dbKeys = createDbKeyStore(dbKeyPath)
    const passphrases = createPassphraseStore(passphrasePath)

    const closeDatabase = (): void => {
      repo?.close()
      repo = null
    }
    const relaunch = (): void => {
      app.relaunch()
      app.exit(0)
    }

    // Registered before the ledger is attempted, because these two are all a refused launch has:
    // the refusal screen reads the first, and offers the second as its only action — and on that
    // path there is no open ledger to register either of them from. Both take a live callback for
    // the same reason: `ledgerStatus` is mutated as startup proceeds, and the restore reads a
    // keystore that outlives every failure that does not replace it.
    registerLedgerStatusHandler(() => ledgerStatus)
    registerRestoreHandler({
      dbPath,
      billsDir,
      getPassphrase: () => passphrases.get(),
      closeDatabase,
      relaunch,
      adoptLedgerKey: (hex) => dbKeys.adopt(hex)
    })

    // The window is created before any of the work below, so that no failure in it can leave the
    // office with a running process, no window and nothing to read. That is not a hypothetical
    // shape: a free identifier in this block threw out of this callback in an earlier draft, and
    // Electron reported an unhandled rejection in the main process rather than crashing — the app
    // came up windowless, which is the one state a refusal screen cannot be built behind.
    createWindow()

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow()
    })

    // The ledger, or the reason there is none. Set in one place and read in one place, so the two
    // cannot drift: `opened` non-null is the whole of "this launch has a ledger".
    let opened: { repo: Ledger; keyHex: string } | null = null

    try {
      ensureBillsDir(billsDir)
      assertKeystoreUsable(allowInsecureKeystore)

      // The file's own header is what says whether this ledger is encrypted; the key store cannot.
      // A key with no database is a fresh machine and not a refusal, and a database with no key is
      // the one case this whole path exists to refuse rather than guess at.
      const encrypted = existsSync(dbPath) && !isPlaintextDatabase(dbPath)
      // A fresh machine is created encrypted below, so it counts as encrypted too.
      ledgerStatus.encryption = !realKeystore ? 'insecure' : encrypted || firstRun ? 'encrypted' : 'plaintext'

      const keyState = dbKeys.state()
      if (encrypted && keyState !== 'present') {
        throw new LedgerUnopenableError(keyState === 'unreadable' ? 'unreadable' : 'missing')
      }

      let keyHex: string
      if (keyState === 'unreadable') {
        // A store that will not unwrap, over a ledger that is not encrypted under it: this key
        // protects nothing on this machine. Moved aside rather than overwritten, because it still
        // holds whatever key that was and a backup may have been written under it — writing a fresh
        // key over the only copy of the old one is the one thing that must not happen. The next
        // launch finds no store at all and creates one, which is the state this one should have
        // been in.
        renameSync(dbKeyPath, `${dbKeyPath}.unreadable`)
        keyHex = dbKeys.create()
      } else if (keyState === 'present') {
        keyHex = dbKeys.read()
      } else {
        keyHex = dbKeys.create()
      }

      // Opened before the images are swept below, so that a key which does not open this ledger
      // stops the launch rather than sealing images under it. `openDatabase` reads after setting the
      // key pragma, which is what makes a wrong key fail here instead of looking healthy until the
      // first query somewhere else.
      opened = { repo: openLedger(dbPath, keyHex), keyHex }
    } catch (error) {
      // Every failure above is a screen. None of them is allowed past this point, because a refusal
      // the office can act on is worth more than a stack trace they cannot.
      ledgerStatus.state = 'refused'
      ledgerStatus.refusal = asRefusal(error)
      // Said out loud as well as stored, because the store is unreadable until Task 8's screens
      // exist: without this line a refused launch prints the renderer's "No handler registered for
      // 'items:list'" and nothing that names the refusal — a sentence about a missing handler, from
      // a process whose ledger never opened. The screen is still what the office reads; this is what
      // the harness and a technician get.
      console.error(refusalLine(ledgerStatus.refusal))
    }

    // The one early return, and it is after the window and the handlers, so the refused launch still
    // has a screen and still has a restore to offer from it.
    if (!opened) return

    const openRepo = opened.repo
    const keyHex = opened.keyHex
    // `repo` is `Ledger | null` at module scope, so it has to be narrowed once here. This
    // local is NOT unreachable once a restore closes the database, which an earlier draft of this
    // comment claimed: it is held by the backup context and by every IPC handler, and
    // `closeDatabase` runs while the restore is still awaiting the "images were not restored"
    // dialog — which is modal and awaited, so the event loop turns and the hourly attempt can fire
    // against a closed connection. That is survivable rather than correct: the driver is
    // better-sqlite3-multiple-ciphers, and a `VACUUM INTO` — which is what `snapshotTo` runs, the
    // fork's own `backup()` refusing an encrypted source — throws against a closed handle, the
    // failure is caught, and nothing is lost. The technical English string it would put in
    // `lastError` never reaches the card either, because this is the path that relaunches:
    // `lastError` lives in memory and a new process starts with it null. The schedule's first line
    // is what makes it unreachable.
    repo = openRepo

    const backup = {
      dbPath,
      billsDir,
      settingsPath,
      repo: openRepo,
      firstRun,
      // The container carries the ledger key so a cold spare can open what a restore leaves on it.
      dbKeyHex: keyHex,
      getPassphrase: () => passphrases.get(),
      lastError: null as string | null
    }

    registerIpcHandlers({
      store: openPosStore(openRepo),
      settingsPath,
      desktopDir: app.getPath('desktop'),
      openReportWindow,
      backup,
      setPassphrase: (value: string) => passphrases.set(value),
      setBackupDir: (dir: string) => {
        writeSettings(settingsPath, { ...readSettings(settingsPath), backupDir: dir })
        // Choosing a folder is the act that removes the usual cause of a failed run — a
        // drive that was not plugged in — and a warning that outlives its cause is worse
        // than no warning. Without this, only a successful run clears `lastError`, so an
        // admin who points the app at a folder that already holds a fresh backup leaves
        // the old error on the card until the next run, which by the staleness rule may
        // be twenty hours away.
        backup.lastError = null
      },
      closeDatabase,
      relaunch
    })

    startBackupSchedule(backup)
  })

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })

  app.on('will-quit', () => {
    repo?.close()
    repo = null
  })
}
