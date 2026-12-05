# Bill Manager — Multi-Clerk Design Spec

**Date:** 2026-09-21
**Status:** Approved (design); not yet implemented
**Supersedes:** the "out of scope" list in §12 of `2026-09-16-bill-manager-design.md`

---

## 1. Purpose

The 2026-09-16 spec describes a single-user, single-machine inventory app. This spec describes the
same app for a **government office with several clerks**, where bills are entered by many people,
approved by a head clerk, and must survive the machine that holds them being destroyed.

It keeps everything the existing app does — the ledger, bill images, Excel export, the date-range
report, the design language — and adds: a bill that can hold many items, a shed a bill belongs to,
user accounts, an approval workflow, an audit log, an encrypted database, and encrypted backups.

## 2. Relationship to the existing spec

§12 of the 2026-09-16 spec lists "Authentication, multi-user, sync, cloud backup, currency
selection, and item categories" as out of scope. Of those, **authentication and multi-user are now
in scope**. Sync is not — see §4. Cloud backup is not — see §9. Currency selection and item
categories remain out of scope.

Everything else in the earlier spec stands unchanged: the stack, the design language, the loading
indicators, the report window, the export behaviour, and the testing approach.

## 3. Constraints from the client

These are fixed. Every decision below follows from them.

1. **One office, one LAN.** Every clerk has their own PC. There is no dedicated server.
2. **Load shedding.** Power fails, and when it does, every machine in the office goes down
   together. No clerk can keep working while another machine is down.
3. **Government project.** Data must not leak to the web. This is the highest-priority constraint.
4. **Non-technical users.** Clerks are not expected to configure anything, read a log, or
   troubleshoot a network.
5. **The client may copy files off a machine.** A database file on a USB stick must be unreadable.

Constraint 2 is what shapes the whole design. Because everyone goes dark together, a machine being
unavailable costs nothing that wasn't already lost — which means the ledger does not need to exist
on more than one machine.

## 4. Topology: one host, many clients

**One machine in the office runs the app in host mode and holds the only copy of the ledger. Every
other clerk runs the same app as a client and talks to it over the LAN.**

There is no replication, no sync, no conflict resolution, and no per-clerk database. This is the
central decision of this spec, and it removes more work than it adds:

- **No sync.** The largest and riskiest piece of a multi-machine design — merging divergent
  ledgers, resolving conflicting edits, propagating approvals, catching up after downtime — does
  not exist. Every client reads and writes the same rows.
- **Reports are always whole.** A total never reflects a partial view, because there is only one.
- **Approval is trivially correct.** An approved bill cannot be re-edited on a machine that hasn't
  heard about the approval yet, because there is no such machine.
- **Fewer copies of the ledger.** One machine instead of ten. For a "nothing may leak" requirement
  this is a security improvement, not a trade-off.
- **No browser.** The app stays an Electron desktop app, which means no browser cache, history, or
  autofill — data stores outside the application's control. It also means a self-signed TLS
  certificate is painless, because there is no browser to train anyone out of clicking through a
  warning.

The rejected alternative was **offline-first**: a full encrypted database on every clerk's PC with
per-clerk two-way sync. It was rejected because its only real advantage — clerks keep working when
another machine is down — does not apply here (constraint 2).

### What this costs

- **The host is the only copy of the ledger.** Backup moves from important to critical-path. See §9.
- **Host availability is business availability.** A dead host stops all work. Covered by a cold
  spare — see §10.
- **The host must be a machine nobody uses for anything else.** If it is someone's desk PC it will
  be shut down at the end of the day, have software installed on it, and become unreliable.
- **A network layer now exists** where there was none. See §8.

## 5. Roles

Two roles. Every user is one or the other.

**Clerk**
- Enters bills, with line items, into a shed.
- Sees **only their own** bills. The host enforces this; a clerk cannot retrieve another clerk's
  bill even by guessing an id.
- May edit their own bill while it is `pending` or `rejected`.
- May not touch their own bill once it is `approved`.
- **May not delete any bill, including their own.** Deletion is the admin's alone. The client was
  explicit that no one but the head clerk may delete a bill that has been added.

**Admin (also the head clerk)**
- Sees every bill from every clerk.
- Approves bills, in batches, from a pending list. May reject an individual bill with a reason,
  which returns it to the owning clerk as `rejected` and editable again.
- May edit or delete any bill, at any status.
- Manages user accounts and the shed list.

The client chose to make the head clerk and the admin the same person. There is therefore no
separation between the power to approve bills and the power to control who may enter them. This is
recorded here as an accepted risk, not an oversight.

### 5.1 Approval semantics

- A bill is created `pending`. It is editable only by its owner (and by the admin).
- **Editing an approved bill returns it to `pending`.** Approval is a statement about specific
  content; if the content changes, the approval is stale and must be re-made. This applies to the
  admin too — the admin's own edits are subject to the same rule. Every such edit is recorded in
  the audit log with the values before and after.
- **Deleting is soft.** A deleted bill keeps its row and is marked deleted; it disappears from
  lists but stays in the audit log. A hard delete would destroy the trail, which defeats §7. Only
  the admin may delete.

## 6. Data model

Five tables replace the single `items` table.

```sql
CREATE TABLE sheds (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  name        TEXT    NOT NULL UNIQUE COLLATE NOCASE,  -- 'A', 'B', ...
  active      INTEGER NOT NULL DEFAULT 1,   -- retired sheds hide, they do not delete
  created_at  TEXT    NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE users (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  username      TEXT    NOT NULL UNIQUE COLLATE NOCASE,  -- login identifier, admin-controlled
  full_name     TEXT    NOT NULL,           -- display name; bills and the audit log show this
  password_hash TEXT    NOT NULL,           -- scrypt$N$r$p$salt$hash
  role          TEXT    NOT NULL,           -- 'clerk' | 'admin'
  active        INTEGER NOT NULL DEFAULT 1, -- retired users hide, they do not delete
  created_at    TEXT    NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE bills (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  shed_id         INTEGER NOT NULL REFERENCES sheds(id),
  supplier_name   TEXT    NOT NULL,
  bill_date       TEXT    NOT NULL,         -- ISO 'YYYY-MM-DD'
  bill_image_path TEXT,                     -- basename inside the bills directory, or NULL
  status          TEXT    NOT NULL,         -- 'pending' | 'approved' | 'rejected'
  reject_reason   TEXT,
  created_by      INTEGER NOT NULL REFERENCES users(id),
  created_at      TEXT    NOT NULL DEFAULT (datetime('now')),
  decided_by      INTEGER REFERENCES users(id),
  decided_at      TEXT,
  deleted_at      TEXT                      -- soft delete; NULL means live
);

CREATE TABLE bill_items (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  bill_id    INTEGER NOT NULL REFERENCES bills(id) ON DELETE CASCADE,
  item_name  TEXT    NOT NULL,
  price      INTEGER NOT NULL,              -- price of one unit, in whole cents: 45.00 stores 4500
  quantity   INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE audit_log (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  at         TEXT    NOT NULL DEFAULT (datetime('now')),
  user_id    INTEGER REFERENCES users(id),
  action     TEXT    NOT NULL,              -- 'login'|'create'|'edit'|'approve'|'reject'|'delete'
  entity     TEXT    NOT NULL,              -- 'bill'|'user'|'shed'
  entity_id  INTEGER,
  before     TEXT,                          -- JSON, NULL for creates
  after      TEXT                           -- JSON, NULL for deletes
);
```

Indexes on `bills(shed_id)`, `bills(created_by)`, `bills(status)`, `bill_items(bill_id)`, and
`audit_log(entity, entity_id)`.

**Three things in the schema below are load-bearing, all added 2026-09-21; see
`2026-09-21-users-roles-design.md`.**

`COLLATE NOCASE` on `username` is not decoration. SQLite's default `UNIQUE` on a TEXT column uses
BINARY collation and is therefore **case-sensitive**, so without it `Ahmed` and `ahmed` are two
distinct accounts — while the login check, written the obvious way, would treat them as one. The
collation makes uniqueness and lookup agree. `NOCASE` folds ASCII only, which is sufficient for the
Latin usernames this office uses and would not be for Urdu script.

`full_name` is separate from `username` because the head clerk reads bills and approves them, and
`ahmed.k` is not what they want to see there. It is editable by its owner; `username` is not, because
it is the login identifier and it appears in every historical audit entry.

`sheds.name` carries the same collation for the same reason. Sheds are rendered as buttons; a shed
named `a` beside one named `A` is two buttons the office cannot tell apart.

**A bill belongs to exactly one shed.** `shed_id` lives on the bill, never on a line item. A
supplier bill covering two sheds is recorded as two bills. This was confirmed by the client.

**The `items` table is migrated, not dropped.** Each existing row becomes a bill with a single line
item, owned by the bootstrap admin, in a shed the migration creates. This matters little in
practice — the client confirmed the app is not yet in real use — but a migration that loses data is
not worth the few lines it saves.

**That migration therefore creates the `users` table and the bootstrap admin**, even though accounts
and login are step 5. `bills.created_by` is a `NOT NULL` foreign key into `users`, so there would be
no row for the migrated bills to reference otherwise. See §13 step 3.

## 7. Audit log

Append-only. Nothing in the application updates or deletes a row in `audit_log`; the only permitted
operation is insert.

Recorded: every login and failed login, every bill create, edit, approve, reject and delete, and
every user and shed change. Each row carries the acting user, the timestamp, and for edits the
complete record before and after as JSON.

The reason this is not deferred to a later spec: once a bill has been edited in place, the previous
version is gone. There is no way to reconstruct that history afterwards, so an audit log added
later can only ever describe the period after it was added. For a government ledger with an
approval step, "who approved this, when, and what did it say at the time" is the question that gets
asked when a figure is disputed.

## 8. The wire

The host runs an HTTP server on the office LAN interface only, on a fixed port (default 7373,
configurable). It does not bind a public interface and makes no outbound connections.

**TLS with a pinned certificate.** At host setup the app generates a self-signed certificate. Each
client is given a short pairing code derived from that certificate's fingerprint, entered once by
the admin. The client pins the certificate and refuses any other, so a rogue machine on the network
cannot impersonate the host. Because the client is an Electron app and not a browser, no
certificate warning is ever shown to a user — the pinning either matches or the connection fails.

**Authentication.** Clerks log in with a username and password; the host verifies against
`users.password_hash` (scrypt via Node's built-in `crypto`, so no new dependency and no native
module) and issues a session token. The client holds the token in memory only — it holds no ledger
data, so there is nothing to cache and re-login after a restart is correct behaviour.

**Host address.** The host is given a static IP (or a DHCP reservation). Each client stores the
address, configured once by the admin alongside the pairing code.

**When the host is unreachable**, the client shows a plain "cannot reach the host" screen with a
retry action and nothing else. No cached data, no offline mode, no local copy. A local cache would
be a second copy of the ledger sitting on a clerk's desk, which is the property this design exists
to remove.

The existing IPC surface in `src/shared/types.ts` keeps its shape; each method becomes a request to
the host. On the host, the same methods are served from the local database directly. The renderer
therefore talks to one interface whether it is running on the host or a client, and the ~2,500-line
React layer is largely unchanged.

## 9. Encryption at rest

`better-sqlite3` is replaced by `better-sqlite3-multiple-ciphers`, **pinned to 12.11.1**. Version
13.x is compiled against Node 22's N-API and SIGSEGVs under Electron 33's Node 20 — verified
empirically. `PRAGMA key` must be the **first** statement on every connection, before
`journal_mode` and `foreign_keys`.

**Key hierarchy.** A random 32-byte database key is generated at host setup. It is stored wrapped by
the operating system keystore — Electron `safeStorage`, which is DPAPI on Windows. The key is
machine-bound: the encrypted database file copied to another machine, or to a USB stick, is
unreadable, which is constraint 5 satisfied.

**Bill images are encrypted too.** They are files on disk, and an image of a supplier invoice leaks
the same information the database does. Images are encrypted with AES-256-GCM under a key derived
from the database key and served to the renderer by decrypting in the main process. A copied
`bills/` directory is as unreadable as a copied database file.

**The backup key is deliberately not machine-bound.** It is derived from a passphrase with scrypt.
This is a requirement, not a preference: the machine that has to restore a backup is the cold spare,
which has a different keystore and therefore cannot unwrap a machine-bound key.

## 10. Backup and recovery

**Backup is the only copy of the ledger.** If the backup is wrong, the ledger is gone. This is the
direct cost of the topology in §4 and it is why backup is the first spec built.

**Nightly, to a drive attached to the host.** Automated, with no user action. This covers the common
failure: the host's disk dies.

**Weekly, to a USB drive rotated out of the building.** This covers the failure the nightly copy
cannot: fire, flood, or theft taking the host and its attached drive together. The rotation is a
human process and must be assigned to a named person.

**The backup container** holds the database, the bill images, and — once §9 exists — the database
key. A clear-text header carries magic bytes and a container version; everything after it is
encrypted.

**Each member is encrypted individually with AES-256-GCM**, under a key derived from the backup
passphrase with scrypt. Per-member AEAD rather than one tag over the whole stream, so a multi-GB
backup streams without being buffered in memory, and each member's tag detects corruption or
tampering without any separate hash list.

**The container encrypts everything it holds under the passphrase, always, regardless of whether
the database is separately encrypted at rest.** This is what lets spec 1 deliver a genuinely
encrypted backup before spec 2 arrives, rather than a plaintext file that is only encrypted later.
Once the database is also encrypted at rest its file is encrypted twice inside the container, which
costs a little time and nothing else.

Every backup is verified by reading it back and confirming each member's tag validates and the
expected members are present, and a failure raises a banner on the host screen that does not clear
until a backup succeeds — a backup job that silently fails for a month looks identical to one that
works.

**The database is snapshotted with the driver's own backup call, never by copying the file.** The
database runs in WAL mode, so a file copy silently omits everything not yet checkpointed.

**When the job runs.** There is no scheduler dependency. On launch, if the last successful backup is
older than 20 hours, one runs in the background; an hourly check covers a session that stays open;
the admin can also trigger one by hand. This covers every way a day can end — host left on, host
shut down at closing, or load shedding — because a missed night is caught the next time the app
opens. A purely timer-based job would leave a permanent, invisible gap for every night the host was
off.

**The passphrase is also stored, wrapped by the operating system keystore, on the host.** That is
what lets the nightly job run with nobody present. It is not machine-bound in the backup itself, so
the same passphrase restores onto the spare.

**If the office forgets the passphrase, every backup becomes permanently unreadable.** There is no
recovery path and no back door, by design. The setup flow forces the passphrase to be entered twice
and requires it to be recorded somewhere the restore process can reach, and the restore rehearsal
below is what proves it was recorded correctly.

**Restore** takes a backup file and a passphrase and writes a complete data directory. In this spec
it runs on first launch — when no database exists the app offers "Start fresh" or "Restore from
backup" — which is exactly the cold-spare scenario and exactly the rehearsal. Restoring over a live
database is deliberately out of scope; it needs a file swap that cannot run while the database is
open. A backup that has never been restored is not a backup.

**No cloud.** The client asked for nightly cloud backup; this was pushed back on and the client
chose the local-plus-offsite-USB design instead. Three reasons, recorded so the decision is not
silently reversed later:

1. It contradicts constraint 3. Encryption changes what a thief can read, not where the data is.
   The entire ledger would leave the building every night by design.
2. The passphrase becomes a single point of total loss. Because the key cannot be machine-bound
   (see §9), it must be a passphrase a human keeps. Lose it, or lose the person who knew it, and
   every backup ever uploaded becomes permanently unreadable. That is worse than having no backup,
   because the office would have believed it was covered.
3. Load shedding takes the internet with it. The nightly job would fail on exactly the nights it
   was needed, and its failure would be invisible.

Cloud may return only with the department's written sign-off that government data may leave the
premises. The local path is built either way and is not wasted if that sign-off arrives.

## 11. Recovery: the cold spare

One dedicated spare PC sits in the office, switched off, with the app installed and host mode
pre-configured. When the host dies, the spare is switched on, the latest backup is restored onto
it, and the clerks reconnect to its address.

The spare is **not** a backup target. A machine that is off cannot receive a nightly job. An earlier
draft proposed backing up to it; that was corrected.

It is a cold spare rather than a hot standby because a standby that replicates continuously
reintroduces exactly the replication complexity §4 removed, in exchange for a faster recovery from
a failure that is rare and, unlike load shedding, not time-critical.

**Recovery is rehearsed before go-live**, from the USB, onto the actual spare, by the person who
would have to do it. The rehearsal is what proves the backup, the passphrase, the spare's host
configuration, and the instructions all work together.

## 12. UI changes

The existing single screen gains three things.

**Sheds as the home screen.** The home page shows the sheds as buttons (A, B, ...). A clerk picks a
shed, then sees and enters bills in that shed. Sheds are an admin-managed list, so adding shed C
needs no new build.

**Bill entry with multiple items.** A bill form has a header — supplier, date, shed, bill image —
and a list of line items below it. **"Add Item" appends a new row at the bottom of that list.** The
existing single-item form becomes one row of this list. The item-name suggestion behaviour from
`lib/suggestions.ts` applies per row.

**The approval list.** The admin gets a screen listing every pending bill across all clerks and
sheds, with the ability to tick the ones that are correct and approve them in one action, and to
reject an individual bill with a reason. Rejection returns the bill to its owner as `rejected`.
Approved and rejected bills leave the list.

Existing screens — the ledger table, search, the report window, the export buttons — carry over.
The design language, the accent colour, the type, and the loading indicator rules from the
2026-09-16 spec are unchanged.

## 13. Build order

Each step is its own spec, plan and implementation cycle. Steps 1–3 are unaffected by the topology
decision in §4, so starting there wastes nothing whichever way the client moves later.

1. **Backup.** First because it is the largest live risk and because §4 makes it critical-path. Small,
   and it changes no existing architecture — it backs up the database as it exists today.
2. **Encryption at rest.** Small, and already proven against Electron 33. Adds `PRAGMA key`, swaps
   the driver, encrypts the bill images, adds the key hierarchy and the setup flow that generates
   it.
3. **The bill becomes a document.** Header plus line items, sheds, the shed home screen, the
   multi-item form, and the migration of the existing `items` table.
   **This step also creates the `users` table and a bootstrap admin account**, and should be planned
   that way. `bills.created_by` is a `NOT NULL` foreign key into `users` (§6), and the migration
   assigns every migrated bill to the bootstrap admin — so the migration cannot run until a user
   row exists. Amended 2026-09-21; as originally written this step was not buildable. Account
   *management*, login and sessions all remain step 5; step 3 creates the table and one row, and
   nothing more. Note that `full_name` (§6) is part of the table as step 3 creates it, which is why
   it had to be settled before step 3 rather than step 5 — adding it later would mean a second
   migration against a table already holding real accounts.
4. **Host mode and the client connection.** The server, the pinned TLS certificate, pairing, and
   the "cannot reach the host" screen. The app gains a mode rather than becoming a different app.
   There are no accounts yet, so clients are trusted on the strength of pairing alone at this step.
5. **Users, roles and approval.** Accounts, login and sessions on the wire from step 4, the roles in
   §5, the approval list, the freeze rules, and the audit log from §7. The `users` table itself
   already exists — step 3 created it with its bootstrap admin — so this step adds the login page,
   the session model, the admin's dashboard and management page, and profile editing. Designed in
   `2026-09-21-users-roles-design.md`.

**Steps 4 and 5 are one release boundary.** Step 4's server cannot identify who is connecting, and
trusts clients on the strength of pairing alone. **Do not cut a release tag between them**, or the
office receives a LAN server with no accounts on it. Build order and release order are not the same
thing here; the difference is a decision, so it is written down rather than assumed.

## 14. Testing

The existing approach stands: Vitest for unit tests on pure logic, an integration layer against a
real SQLite file, and the smoke harness for the built app.

Additions:

- **Encryption tests must use a real file, never `:memory:`.** SQLCipher cannot key an in-memory
  database — it fails with "Setting key not supported for in-memory or temporary databases".
- **Permission rules are tested at the host, not the UI.** A clerk requesting another clerk's bill
  by id must be refused by the host, and that refusal is the test that matters.
- **A test asserts that nothing in the application updates or deletes a row in `audit_log`.**
- **Backup verification is tested by corrupting a backup and asserting the check fails**, not only
  by asserting a good backup passes.
- **The restore path is tested end to end**, since it is the one procedure that only ever runs under
  pressure.

## 15. Out of scope

Unchanged from the 2026-09-16 spec: currency selection, item categories. Newly confirmed as out of
scope: cloud backup (§10), any replication or sync (§4), a browser or web client (§4), a hot-standby
replica (§11), multiple offices, and mobile.

## 16. Open items

- **Which machine is the host, and which is the spare.** Not yet confirmed with the client. Does
  not block steps 1–3.
- **Whether the department permits any cloud service**, in writing. Blocks only a future cloud
  backup; the local path is unaffected.
- **The published v1.0.0 release carries the old wizard installer**, not the one-click build. It
  needs a new tag. Unrelated to this programme but outstanding.
