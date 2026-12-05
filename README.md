# Vapebar POS

An offline point-of-sale app for the Vapebar vape shop, built with Electron, React, Tailwind and an encrypted SQLite database (`better-sqlite3-multiple-ciphers`).

The infrastructure comes from the earlier Bill Manager project: encrypted storage, backups, reports and packaging. The POS domain (brands, products, sales) is new.

```bash
npm install
npm run dev        # launch with hot reload
npm test           # unit tests (plain Node)
npm run typecheck
npm run build:win  # NSIS installer (run on Windows, see .github/workflows in bill_managmnet)
```

## Structure

```
src/
├─ shared/                 Imported by main, preload and renderer
│  ├─ types.ts             Brand, Product, Sale, SaleInput, ReportLine, VapebarApi
│  ├─ currency.ts          Rs formatting (integer cents everywhere)
│  ├─ totals.ts            Line and grand totals, in cents
│  ├─ dates.ts, report.ts  ISO dates, date ranges, report file names
│  └─ backup-staleness.ts
├─ main/
│  ├─ index.ts             Startup: keystore, open ledger, register IPC, backup schedule
│  ├─ ipc.ts               Every ipcMain handler
│  ├─ pos/store.ts         POS schema and logic: brands, products (one row per SKU), sales
│  ├─ core/                Reused from Bill Manager
│  │  ├─ connection.ts     Open the encrypted SQLite ledger, snapshot it
│  │  ├─ db-key.ts         Ledger key wrapped by the OS keystore
│  │  ├─ passphrase.ts     Backup passphrase store
│  │  ├─ refusal.ts        Turns a failed startup into a message the shop can act on
│  │  ├─ settings.ts       settings.json
│  │  ├─ images.ts         Encrypted image files (product photos, later)
│  │  └─ image-crypto.ts
│  ├─ backup/              Encrypted backup and restore (.vbbackup), hourly staleness check
│  └─ reports/             Sales report as Excel or PDF, for a date range
├─ preload/                contextBridge: window.api
└─ renderer/src/
   ├─ App.tsx              Main window shell (the till goes here)
   ├─ ReportWindow.tsx     Report window
   ├─ components/          BackupCard, ReportCard, DatePickerField, SearchBox, Orb, ui/ (shadcn)
   └─ lib/                 api (bridge wrapper), format (price parsing), utils
```

`docs/reference/` holds the Bill Manager design specs. The multi-clerk and users/roles specs there apply to cashier logins.

## Data model

- **brands**: Tokyo, OXBAR and Refill are seeded on first run. Add more from the UI.
- **refills**: three products (`Refill 2.5ml`, `Refill 3ml`, `Refill 5ml`, category `refill`) are seeded at Rs 0. Set their prices on the Stock tab. Refills have no flavour and no stock count. They cannot be sold until they have a price.
- **products**: one row per item on the shelf (brand, model, flavour, strength). Each row has a category (`disposable`, `freebase`, `salt-nic`, `pod-kit`, `pod-coil`, `accessory`), puffs or ml, an optional barcode, cost and price in cents, and stock. A product is archived, never deleted, so past sales still resolve.
- **returns** and **return_items**: each return belongs to one sale, records the amount refunded, and lowers what can still be returned from that sale. Reports show returns as negative quantities on the day they happened.
- **sales** and **sale_items**: each line keeps the product name and price at the time of sale. The till sends only product ids and quantities. The main process reads prices from the database and lowers stock in the same transaction, so a sale can never take stock below zero.

Data lives in `~/.config/Vapebar/` (Linux) or `%APPDATA%\Vapebar\` (Windows) as `vapebar.db`, encrypted at rest.

## At the counter

- **Scanning works anywhere**: you never need to click into a field first. The app recognises a scan by its speed (`src/renderer/src/lib/scanner.ts`: keys less than 40ms apart, at least 6 characters, then Enter). Adjust `MAX_GAP_MS` if a slow scanner is missed.
- **Till tab**: scanning a known item puts it on the bill. Scanning an unknown barcode opens New item (name, price, how many), and the item goes on the bill once saved. Type a name to find items without a barcode. Discount is behind a small link. F12 charges the bill.
- **Stock tab**: scanning a new box opens New item. Scanning a known box opens "How many arrived?", and each further scan of the same box adds 1. The Refill panel under the scan box has one button per refill size.
- **Sales & returns tab**: pick a day to see its sales, or open any receipt by number. Choose how many of each item came back and press Refund. Stock goes back on the shelf (except refills), the refund goes out the way the sale was paid, and a refund slip prints. Any discount is shared out in proportion, so returning a whole receipt refunds exactly what was paid.
- **Day close** (same tab): sales count, gross, discounts, money taken by cash, card and bank, refunds, and the cash that should be in the drawer. Enter the cash you counted to see whether you are over or short, then press Print for a slip.
- **Receipts** print silently on the printer chosen under **Settings → Receipt printer**, or on the system default if none is chosen. Set the thermal printer's driver paper size to the 80mm roll and use **Test print** to check it. If printing fails, the sale is still saved and you can reprint.
- Shop name, address, phone and receipt footer are in `src/shared/shop.ts`.
