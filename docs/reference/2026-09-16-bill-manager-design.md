# Bill Manager — Design Spec

**Date:** 2026-09-16
**Status:** Approved
**Target:** 100% offline, zero-configuration desktop inventory app for non-technical users.

---

## 1. Purpose

A single-window desktop app for keeping a **hardware inventory**. A non-technical user records
each item, attaches a photo of its bill or invoice, browses and searches what they've recorded,
and exports the whole ledger to a spreadsheet on their Desktop. No network, no accounts, no
configuration.

## 2. Stack

| Concern | Choice |
|---|---|
| Shell | Electron |
| Build | electron-vite (React template) |
| UI | React 18 + Tailwind CSS 3.4 + shadcn/ui (vendored source) |
| Animation | Framer Motion; `thinking-orbs` for loading indicators |
| Toasts | Sonner |
| Storage | better-sqlite3 |
| Files | Node `fs` |
| Export | ExcelJS |
| Tests | Vitest |

Tailwind 3.4 is pinned rather than 4.x so the vendored shadcn component sources apply
unchanged. shadcn components are vendored by hand into `src/renderer/src/components/ui/`
rather than installed via the interactive CLI — same output, deterministic, no prompts.

`react-day-picker` is pinned to `^8.10.1` so the shadcn Calendar uses its stable v8 class-name
API.

`thinking-orbs` is the one third-party UI component in the app. It ships a canvas and no runtime
dependencies, so it costs nothing at runtime but a bundle entry, and it keeps working offline. It
is wrapped by `components/Orb.tsx` rather than used directly, which pins the theme in one place —
see *Loading indicators* below.

## 3. Repository layout

```
bill_managmnet/
├─ electron.vite.config.ts      # externalizes better-sqlite3 + exceljs from the main bundle
├─ electron-builder.yml         # AppImage + NSIS + dmg targets
├─ tailwind.config.js, postcss.config.js
├─ tsconfig.json + tsconfig.node.json + tsconfig.web.json
├─ src/
│  ├─ shared/
│  │  ├─ types.ts               # Item, ItemInput, the window.api surface
│  │  ├─ currency.ts            # Currency symbol, locale, Excel number format, formatCents
│  │  ├─ dates.ts               # ISO parsing, display formatting, validity
│  │  ├─ totals.ts              # Line totals and grand totals, in cents
│  │  └─ report.ts              # Date ranges: validation, filtering, naming
│  ├─ main/
│  │  ├─ index.ts               # lifecycle, both windows, bill:// protocol, path wiring
│  │  ├─ db.ts                  # better-sqlite3 access — takes dbPath as an argument
│  │  ├─ bills.ts               # image import + orphan cleanup
│  │  ├─ excel.ts               # ExcelJS: the full export and the report workbook
│  │  ├─ report-html.ts         # the report as a standalone HTML document (pure)
│  │  ├─ report-pdf.ts          # renders that HTML to a PDF via Chromium
│  │  └─ ipc.ts                 # every ipcMain.handle registration
│  ├─ preload/index.ts          # contextBridge surface
│  └─ renderer/
│     ├─ index.html
│     └─ src/
│        ├─ main.tsx, App.tsx, ReportWindow.tsx, index.css
│        ├─ components/ui/      # vendored shadcn
│        ├─ components/         # ItemTable, ItemForm, ReportCard, Orb, DatePickerField, …
│        └─ lib/api.ts, format.ts, search.ts
└─ tests/                       # vitest, plain Node — no Electron harness
```

## 4. Data model

```sql
CREATE TABLE items (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  item_name       TEXT    NOT NULL,
  price           INTEGER NOT NULL,      -- unit price, in cents
  quantity        INTEGER NOT NULL DEFAULT 1,
  date_added      TEXT    NOT NULL,      -- ISO 'YYYY-MM-DD'
  bill_image_path TEXT,                  -- basename only, e.g. 'a1b2c3.jpg'
  created_at      TEXT    NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_items_date ON items(date_added);
```

### Money

`price` is an **INTEGER count of cents** and is the price of a **single unit**.
`45.00` is stored as `4500`. This prevents floating-point drift in SUM aggregations; a REAL
column produces totals like `1234.5600000000002`. All decimal formatting to `Rs XX.XX` happens
in the React UI (`lib/format.ts`) and in the ExcelJS export (`main/excel.ts`). Parsing user input
to cents happens once, at the form boundary.

### Quantity and line totals

`quantity` is a real column, not a report-only field. A row is worth
`price × quantity`, so an item at Rs 1000.00 with a quantity of 2 contributes Rs 2000.00.

That arithmetic lives in exactly one place, `src/shared/totals.ts`, which both the renderer and
the main process import. The multiplication happens in cents, so a line total is always an exact
integer; the conversion to decimal happens once, at display or export. Keeping one implementation
means the on-screen total, the spreadsheet, and the report cannot disagree.

The table therefore shows **Qty**, **Unit price**, and **Total** as separate columns, and the form
spells out the multiplication (`3 × Rs 4,500.00 = Rs 13,500.00`) as the user types. A row's total
is only ever a surprise if the app has failed to explain it.

### Schema migration

`CREATE TABLE IF NOT EXISTS` leaves an existing table untouched, so a column added after the first
release never appears on its own. `openDatabase` runs a `migrate` step after applying the schema:
it reads `PRAGMA table_info(items)` and issues `ALTER TABLE items ADD COLUMN quantity INTEGER NOT
NULL DEFAULT 1` if the column is absent. The guard makes this safe on every startup.

Rows written before quantities existed each stood for a single unit, which is what the `DEFAULT 1`
backfills for them.

### Currency

Amounts are shown and exported in **Pakistani Rupees**, written `Rs 1,234.56`. Digit grouping is
threes (`en-PK`), which is how PKR appears in Pakistani banking software — not the lakh/crore
grouping `en-IN` would produce.

The symbol and locale live in `src/shared/currency.ts`, imported by both the renderer's
`lib/format.ts` and the main process's `excel.ts`, so the UI and the spreadsheet cannot drift
apart. The Excel number format quotes the symbol as a literal rather than using a
locale-dependent currency token, so the figure reads identically whatever regional settings the
reader's Excel is set to.

There is no currency picker; changing the app's currency means editing that one file.

### Image paths

`bill_image_path` stores only the **basename**. Absolute paths would break the database as
soon as it moves between machines or operating systems, which matters because this app ships
for Linux, Windows, and macOS from one codebase.

### Data directory

`userData` comes from `app.getPath('userData')`, resolving to
`~/.config/Bill Manager/` on Linux. `main/index.ts` calls `app.setName('Bill Manager')`
before the first `getPath` call: without it an unpackaged run falls back to Electron's default
app name and writes to `~/.config/Electron/`, a different directory from the packaged build,
which electron-builder names after `productName`. Setting it explicitly keeps development and
production pointed at the same data.

Files live at `{userData}/items.db` and `{userData}/bills/{uuid}.{ext}`. Nothing is written
outside those paths, and `exceljs` writes only to `app.getPath('desktop')` on demand.

### Testability boundary

`db.ts` never imports `electron`. It receives `dbPath` as a function argument.
`main/index.ts` is the only module that calls `app.getPath` and hands the resolved paths down.
This keeps the entire data layer runnable under plain Node in Vitest with no Electron harness.

## 5. IPC contract

Renderer runs with `contextIsolation: true` and `nodeIntegration: false`. The preload exposes
exactly ten calls.

| Channel | Arguments | Returns |
|---|---|---|
| `items:list` | — | `Item[]` |
| `items:create` | `ItemInput` | `Item` |
| `items:update` | `id: number, ItemInput` | `Item` |
| `items:delete` | `id: number` | `{ ok: true }` |
| `bills:attach` | — | `string \| null` (stored basename) |
| `bills:discard` | `imageName: string` | `{ ok: true }` |
| `export:excel` | — | `{ path: string } \| { error: string }` |
| `report:open-window` | — | `{ ok: true }` |
| `report:excel` | `DateRange` | `{ path: string } \| { error: string }` |
| `report:pdf` | `DateRange` | `{ path: string } \| { error: string }` |

`ItemInput` is `{ item_name, price, quantity, date_added, bill_image_path }`.
`DateRange` is `{ from, to }`, both `YYYY-MM-DD`, inclusive.

`report:open-window` takes no arguments and returns nothing useful: the main process owns the
window, and the caller only needs to know the request was accepted.

Errors are returned as values where the UI needs to display them, and rejections elsewhere are
unwrapped in the renderer's `lib/api.ts` so the main process's own user-facing sentence reaches
the toast intact.

### Why attaching copies immediately

`bills:attach` opens the native dialog **and copies the file in the same call**, returning the
stored basename. This was refined during implementation: the form has to preview the chosen
image, and the custom `bill://` protocol can only serve files that are already inside the bills
directory.

The cost is that a form session can leave an unreferenced file behind. `bills:discard` closes
that hole — the renderer calls it when the user replaces an attached image, removes it, or backs
out of the form. `bills:discard` refuses to delete a file that any row still references, so it
can never break a saved record.

### Image transport

Bill images are served over a custom `bill://` protocol registered in the main process and
mapped to `{userData}/bills`. They are **not** sent as base64 over IPC: a multi-megabyte scan
would be re-serialized on every table render and stall the UI. Only bare filenames resolve, so a
crafted `..%2F` sequence cannot escape the bills directory.

## 6. User interface

One screen. Header (title + Export button) → Add Item form card → search box → data table.

- **Form:** item name `Input`, price `Input`, quantity `Input`, shadcn `Calendar` inside a
  `Popover`, "Attach bill" button opening a native file dialog, thumbnail preview, submit
  `Button`. The quantity field carries a live hint showing the unit price multiplied out.
- **Search box:** filters the table by `item_name`, case-insensitive substring match. Sits
  directly above the table.
- **Table:** Date / Item / Qty / Unit price / Total / bill thumbnail / row actions.
- **Header:** item count, unit count, and the grand total.
- **View:** Framer Motion fade-in modal showing the full bill image.
- **Edit:** the same form component inside a `Dialog`, pre-filled; can replace the image.
- **Delete:** confirmation `Dialog`, then removes the row and unlinks the image file if no
  other row references it.
- **Toasts:** Sonner, on create / update / delete / export success and failure.
- **Theme:** light mode, steel-grey palette, responsive grid. See §6.1.

### 6.1 Look and feel

The brief for this pass was "make it attractive". The constraint that shaped every choice is that
the person using it is not technical and is looking at a column of figures all day, so anything
bought with contrast was not worth buying.

**The accent is one hue, in three places.** The palette was pure zinc — no hue at all — which is
why it read flat rather than plain. It now carries a deep oxide red (`8 67% 38%`), the colour of the
cloth binding on the account book this app replaces. It appears in exactly three places: the mark in
each window's header, the rule closing that header, and the focus ring. Everything else stays
neutral, which is what keeps those three reading as the app's own rather than as decoration.

Red is used as ink and cloth, never as a figure or a signal. The grand total is set in the ordinary
foreground colour and is simply the largest thing on the page, because it is the number someone
opens the app to see. The destructive red is left at its stock bright coral, deliberately far enough
from the oxide to never be confused with it.

**The neutrals stay cool.** Steel is the material this inventory is made of, so the grey is the
subject's own colour rather than a default that happened to be there. Warming it toward cream would
have been the more obviously "designed" move and the wrong one.

**Type is bundled, not fetched.** Archivo, one variable file, latin subset, 35 KB, in
`src/renderer/src/assets/`. An offline app whose typeface resolves to a CDN is an app that renders
in a fallback face on the machine it actually runs on. It was chosen for its figures: this screen is
mostly a column of money, and its digits share an advance width, so `tabular-nums` genuinely aligns
the column. That was verified rather than assumed — `1111` and `8888` both measure 36.359375 px —
and `npm run smoke` now asserts it, because a font that silently fails to load breaks alignment
without breaking anything visible.

An item name typed in Urdu falls through to the system face, which draws the script properly;
Archivo has no Arabic coverage and the fallback chain says so explicitly.

**Line totals are the loud figures.** Qty and unit price are muted, the line total is not: the
multiplied number is the one that adds up to the header. The table head sits on a tinted band rather
than a heavier rule, so it separates from the first row of figures without competing with the brand
rule above.

**Refused:** background images, decorative gradients, glassmorphism, an animated background, a
hero section, and dark mode. Each costs contrast on the screens that matter and reads as a website
rather than a tool.

One defect was found by looking at screenshots rather than at code: lucide's `Receipt` icon draws a
**dollar sign** inside it, so the app's own mark and every "no bill attached" placeholder were
showing `$` in a rupee app. Both now use `ReceiptText`, which is a receipt with ruled lines and no
currency glyph.

### 6.2 Focus in a confirmation dialog

The delete dialog deliberately does not pre-select an action. Radix would otherwise focus Cancel on
open, which paints the brand focus ring — a red outline on the safe choice, sitting beside a red
Delete. Nothing in that dialog needs typing, so focus goes to the panel and Tab reaches either
button. The edit dialog is the opposite case and keeps its default: someone opening it usually wants
to type, so its first field is focused.

### 6.3 Suggestions under the item name

Typing in the item name field offers the names already in the ledger, each with the price from its
most recent entry. Choosing one fills the name and the price. The rules live in
`src/renderer/src/lib/suggestions.ts` — pure, DOM-free, and unit tested — so the component that
draws the list, `components/ItemNameField.tsx`, holds no rules of its own.

**No new IPC and no new data.** `App` already holds the loaded ledger, and `db.ts`'s `list()` already
returns `ORDER BY date_added DESC, id DESC`. Recency is therefore a property the renderer already
has, and the price to quote is simply the first row seen for a name. Nothing is sorted, nothing is
fetched, no dependency was added.

**Rules.**

| | |
|---|---|
| Matching | Case-insensitive substring, deliberately the same rule as the search box, so a word that finds three rows also finds those three names |
| Dedupe | One row per name, case-folded, keeping the most recent spelling and price |
| Ranking | Names beginning with the query first, then the rest; stable within each group, so the ledger's recency order survives |
| Cap | 6, then the list scrolls |
| Suppressed | An empty query; no matches; and a name that *is* the query, since choosing it could only fill in a price for a name already typed |

**Two decisions that went the less obvious way.**

*Nothing is highlighted when the list opens.* Highlighting the first row is the usual choice and it
is wrong here: Enter would take a suggestion, and someone adding a genuinely new item called
"Hammer" while "Hammer Drill 13mm" exists would have it silently renamed and repriced. Enter keeps
meaning "save what I typed" until a row is chosen deliberately.

*Escape is claimed by a capture listener on `window`, not by the field's own key handler.* Radix
registers its Escape listener on `document` with `{ capture: true }`
(`@radix-ui/react-dismissable-layer`), which runs before the event reaches the input — so an
`onKeyDown` on the field never sees the key first and `stopPropagation` there does nothing. Capture
order is window → document → … → target, so a capture listener on `window` is reached ahead of
Radix's. It is registered only while the list is open, so the next Escape still closes the dialog.
This was found by the smoke check written for it, which failed the first time.

**Accessibility.** A real combobox, not a div that looks like one: `combobox` with
`aria-expanded`/`aria-controls`/`aria-activedescendant` on the input, `listbox` and `option` with
`aria-selected` on the list. `aria-activedescendant` is what lets the highlight move while focus
stays in the input, which is why the list is fully keyboard-drivable. Rows are chosen on `mousedown`
with `preventDefault`, because a `click` would blur the input first and the blur closes the list out
from under the pointer.

## 7. Excel export

Written by ExcelJS in the main process to `{Desktop}/bill-managmnet-YYYY-MM-DD_HHmm.xlsx`.

- **Sheet 1 "Items":** Date | Item | Qty | Unit price | Total | Bill — bold frozen header row,
  both money columns `numFmt '"Rs "#,##0.00'`, autofilter, a total row carrying both the summed
  units and the summed line totals.
- **Sheet 2 "Summary":** row count, unit count, grand total, per-date subtotals.

The workbook is written to a temporary file and then renamed into place, so a crash mid-write
never leaves a truncated `.xlsx` where a valid one used to be.

If the destination is locked (`EBUSY` / `EPERM` — the user has the file open in Excel), the
handler returns an error and the UI toasts: "Close the file in Excel and try again."

## 8. Reports

A report covers an inclusive date range and can be saved as a spreadsheet or a PDF. Both outputs
read the same rows through the same filter and the same total arithmetic, so the two files cannot
disagree.

### It lives in its own window

The report is a different job from recording items, and the home screen is busy enough without it,
so it opens in a second window from a **Report** button in the header. The main process owns that
window: `ipc.ts` receives an `openReportWindow` callback rather than creating windows itself, which
keeps `index.ts` the only module that does.

```mermaid
graph LR
  A["Welcome screen<br/>Report button"] -->|"report:open-window"| B["Main process"]
  B -->|"opens / focuses"| C["Report window<br/>index.html#report"]
  C -->|"report:pdf · report:excel"| B
  B --> D["Desktop"]
```

One renderer bundle serves both windows. `main.tsx` reads `location.hash` and renders
`ReportWindow` for `#report`, `App` otherwise. A second HTML entry would have meant a second bundle
and a second copy of every shared module; a hash costs nothing and keeps the two in step.

The window is deliberately **not** a child of the main window — a child always stacks above its
parent and minimises with it. It is closed alongside the main window instead, so it can never be
left orphaned with no way back.

### The document

`report-html.ts` builds a self-contained HTML document: no external stylesheet, font, or image, so
it renders identically on a machine that has never been online. Item names are escaped, so a name
containing `<` appears as typed rather than corrupting the document.

`report-pdf.ts` is the only Electron-aware part. It writes the markup to a scratch file — a report
of a few thousand rows would be a multi-megabyte `data:` URL, and Chromium caps how much it will
navigate to — loads it into a hidden window with `javascript: false`, and calls `printToPDF`. The
PDF lands in a temporary name and is renamed into place, for the same reason as the spreadsheet
export.

The generation stamp is written as `16 Sep 2026 at 4:43 pm` rather than left to `toLocaleString`,
whose `9/16/2026` is read as 9 September by half the world.

### The spreadsheet

One `Report` sheet, laid out as a document rather than a working sheet: a title block naming the
range, the rows, then a total. No autofilter and no frozen panes — this is the sheet that gets
handed to someone. Page setup fits it to one page across.

## 9. Loading indicators

`components/Orb.tsx` wraps the `thinking-orbs` component. The library ships nine animations tuned
for AI assistant UIs; only two describe anything this app does, and only those two are used:

- **`searching`** (64 px) — a scan sweeping a dotted globe, for reading the ledger.
- **`working`** (20 px) — particles on tilted orbits, for a button mid-save.

The other seven are deliberately unused. The theme is pinned to `light` rather than left on the
default `auto`: the app is light-only, so on a machine set to dark mode `auto` would draw light ink
on white cards — an invisible orb.

### Revealed only after a real wait

Every indicator goes through `useDelayedFlag(active, 300)`, which turns true only once the work has
already been running for 300 ms. Measured on this machine:

| rows | PDF report | Excel report |
|---|---|---|
| ~10 | 146 ms | 39 ms |
| ~410 | 228 ms | 35 ms |
| ~3010 | 1656 ms | 145 ms |

Excel never crosses the threshold, so it never animates. A typical PDF does not either. Only a
genuinely slow write shows an indicator — and once shown, it stays for the rest of the wait rather
than blinking out. An indicator that appears and vanishes within two frames reads as a glitch, not
as feedback.

The one wait that gets **no** indicator is attaching a bill image. That wait is the person choosing
a file in a native dialog, not the app working, and it can last minutes; an animation running
throughout would be pure noise.

### The indicator must not move the button it sits in

The orb canvas is 20 px; the lucide icons it replaces are 16 px. Swapping one for the other
mid-click changed the width of the home header's Report button from 143 px to 147 px — its border
and background jumped 4 px left and back, which reads as the button twitching, not as progress.

`components/ButtonIcon.tsx` fixes this: one fixed 20 px slot that holds either the icon or the orb,
so every button that can go busy keeps its width. The `mr-2` lives inside the slot, so call sites
supply only the icon. All four busy buttons use it (`ReportButton`, `ExportButton`, and both
`ReportCard` buttons), so the jump cannot be reintroduced one button at a time.

`ExportButton` still changes its label — "Export to Excel" to "Exporting…" — and that does change
its width. That is deliberate: it is immediate, honest feedback rather than an animation artifact,
and it is the only button that does it.

### Content must not be cropped by a small window

The report window is 560×560. A shadcn calendar is ~287 px tall, which does not fit below the
**To** field in that window, and Radix's collision handling had nowhere to flip to. Measured before
the fix:

| window | field | result |
|---|---|---|
| 560×560 | To | bottom 563 vs viewport 560 — 3 px cut |
| 460×460 | From | bottom 495 vs 460 — 35 px cut |
| 460×460 | To | flipped above, top at −36 — 36 px cut, month heading gone |

`DatePickerField` now passes `collisionPadding={8}` and caps the popover to
`var(--radix-popper-available-height)` with `overflow-y: auto`. The popover therefore flips, or
scrolls, but never leaves the window. Verified inside the viewport at 560×560, 460×460, 460×820,
and 700×700.

The report window's `minHeight` is 560 for the same reason: at 460 wide the card is 501 px tall, so
the Save buttons would otherwise fall below the fold.

## 10. Testing

### Unit tests — Vitest, plain Node, no Electron

- money parse/format round-trip, including 0, negative, and non-numeric input
- quantity parsing, including fractions, zero, and non-numeric input
- line-total and grand-total arithmetic, in cents
- date validity, display formatting, and the generation stamp
- `db.ts` full CRUD against a temp-file SQLite database
- the quantity migration, against a database built with the pre-quantity schema
- orphaned-image detection on delete
- date-range validation, inclusive filtering, and report naming
- suggestion matching, dedupe, ranking, the cap, and the exact-match suppression
- the report document's rows, totals, escaping, and empty case — as markup, with no browser
- Excel row mapping and total arithmetic for both the full export and the report, verified through
  a real xlsx write/read round-trip

### Smoke test — `npm run smoke`

`scripts/smoke.mjs` boots the built app against a throwaway `--user-data-dir` and drives it over
the Chrome DevTools Protocol. It asserts 52 things a build cannot: that the window renders, that
the preload bridge exposes all ten methods, that items can be created, listed, and deleted through
real IPC, that validation rejects bad input with a readable message, that money and dates render
formatted, that a row shows its quantity and its multiplied total, that search filters the table,
that the `bill://` protocol refuses path traversal, that the home screen carries **no** report
controls, that the Report button opens a second window which renders its own page and writes both
files, and that an export actually lands on the Desktop (the files are removed afterwards).

Three of those checks guard the design pass, and each covers a failure that is invisible in a build
and in a unit test: that the bundled typeface actually loaded rather than falling back, that its
figures are tabular enough to align a column of money, and that no button changes width when its
icon is swapped for the loading orb. The last one is measured against the resting markup of the
form's submit button, the delete confirmation, and the Report button, so a fourth busy button
cannot be added later without the invariant being asserted on it.

The suite follows the report into its second window by reconnecting to the target whose URL carries
`#report`. Console errors are captured separately for each window, because a `window` global set in
one page is invisible from the other.

The throwaway data directory means the test never touches real items, and it gives the app its own
single-instance lock so a running copy cannot interfere. A watchdog fails the run rather than
hanging it.

### What the smoke test cannot check

The loading indicators are not asserted there. Their whole design is that they appear only after
300 ms, and most of the operations they cover finish in less than that — any check would be a race.
They were verified instead by polling the DOM at 80 ms intervals through a deliberately slow
report, which showed no canvas before 300 ms and one from 320 ms onward.

### The native-module ABI flip

`better-sqlite3` is a native module, and Node and Electron use different ABIs. The same compiled
binary cannot serve both:

- **Electron** (the app) needs a build against Electron's headers.
- **Vitest** (plain Node) needs a build against Node's headers.

`scripts/native-abi.mjs` handles both directions and is wired into every consumer as an npm
pre-hook: `node` before `test`, `electron` before `dev`, `build`, `build:*`, `preview`, and
`smoke`.

The script exists rather than two plain npm commands because `npm rebuild` replaces the `.node`
binary but leaves `@electron/rebuild`'s `build/Release/.forge-meta` marker untouched. That marker
records the Electron ABI, so the next `install-app-deps` reads it, concludes the module is already
correct, and silently skips the rebuild — producing a packaged app that crashes at startup with a
`NODE_MODULE_VERSION` mismatch. Clearing the marker forces the rebuild to happen.

## 11. Verification status

Verified in this environment:

- 162 unit tests pass (`npm test`)
- `npm run typecheck` passes for both the Node and the web TypeScript projects
- `npm run build` produces main, preload, and renderer bundles
- All 52 smoke checks pass against the built app (`npm run smoke`)
- The app was driven over CDP to confirm the UI renders, that a row's quantity and multiplied
  total appear, that the Excel export writes a real file, that the report window opens as a second
  window and writes both a real `.xlsx` and a real PDF (checked by its `%PDF-` magic bytes, since
  `printToPDF` can resolve with a broken document that a filename check would miss), and that the
  loading indicator appears only after 300 ms of genuine work

Not verified:

- **The report's PDF layout beyond one page.** A three-thousand-row report takes over a second to
  render and was timed, but only single-page output was inspected visually.
- **The quantity migration against a real pre-existing database.** No database written by the
  first release exists on this machine, so the migration is covered by a constructed fixture
  whose schema is itself asserted to lack the column.
- **Windows (NSIS) and macOS (dmg) builds.** The configuration ships, but neither target is
  tested: a dmg requires a macOS host, and a signed `.exe` cannot be produced on Linux.
- **Relative asset paths in a packaged AppImage.** The renderer loads over `file://` in an
  unpackaged run, which is confirmed working; the asar-packaged path is not.
- **Native file dialog interaction** (`bills:attach`), since a dialog cannot be driven headlessly.
  The image copy, orphan cleanup, and `bill://` serving it feeds were exercised directly instead.

## 12. Out of scope

Authentication, multi-user, sync, cloud backup, currency selection, and item categories. No PDF
was requested for the full-ledger export, only for the date-range report. The table has no
pagination — search covers the long-list case.
