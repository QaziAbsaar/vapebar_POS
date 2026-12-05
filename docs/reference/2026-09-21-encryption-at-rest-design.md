# Bill Manager — Encryption at Rest Design Spec

**Step 2 of 5** in the multi-clerk programme. The umbrella spec is
`2026-09-21-multi-clerk-design.md`; where this document and that one disagree, that one is
authority and this one is wrong.

§9 of that spec already fixed the *policy* for encryption at rest: a random database key, wrapped
by the operating system keystore, machine-bound, with bill images encrypted under it. This document
does not reopen any of that. **It is the engineering §9 left open** — where the key lives, how an
existing plaintext database becomes an encrypted one, what happens when the keystore cannot unwrap
the key, and how any of it can be tested.

---

## 1. Purpose

Make the ledger unreadable to anyone who copies the files. This is constraint 5 of the umbrella
spec, and it is the constraint the client stated most plainly:

> "if someone copies the database files in the external drive or anything, they cannot see whats
> inside the database there must be encryption to the database as well"

Today, copying `items.db` and the `bills/` folder out of `userData` yields the entire ledger in the
clear. After this step it yields ciphertext.

---

## 2. What this spec decides

| Decision | Chosen | Rejected, and why |
|---|---|---|
| Where the key comes from | A random 32-byte key, wrapped by the OS keystore | Derived from the backup passphrase — that makes the ledger's key a thing a human must remember, and umbrella §10 already establishes that losing that passphrase loses everything; two independent secrets is one fewer single point of total loss. A key derived from the machine's hardware ID — not secret, and it cannot survive the hardware being replaced, which umbrella §11 expects. |
| Whether the key is machine-bound | Yes, via DPAPI user scope on Windows | Machine scope — Electron's `safeStorage` does not offer it, and it would let any Windows account on that PC unwrap the key. |
| Driver | `better-sqlite3-multiple-ciphers`, **pinned to exactly `12.11.1`** | v13 SIGSEGVs under Electron 33 (Node 20) — verified empirically, see §3. `^12.11.1` is also rejected: the pin is the point. |
| Raw key vs. passphrase | Raw 32-byte key (`PRAGMA key = "x'…'"`) | Passing a passphrase string, which makes SQLCipher run PBKDF2 over a secret that is *already* 32 random bytes. Pure cost, no benefit. |
| Bill images | **In scope**, encrypted under a key derived from the database key | Leaving them — umbrella §9's argument stands: a photograph of a supplier invoice leaks what the database leaks, and a copied `bills/` folder beside an encrypted database is a hole that the UI would implicitly deny. |
| When the keystore cannot unwrap the key | **Refuse, and offer only restore-from-backup** | Confirmed by the client 2026-09-21. An in-place unlock from the written passphrase was offered and declined: it would mean the PC plus the passphrase yields the whole ledger, so machine-binding would stop being absolute. |
| When there is no keystore at all | **Refuse to open the database**, plus a test-only hatch (§11) | `safeStorage` does not fail loudly — it silently falls back to a hardcoded key. Proceeding would produce a database that is encrypted in appearance only. |
| Migrating a plaintext database | Copy into a staged encrypted file, verify, atomic rename (§6) | `sqlcipher_export` — **not present in this driver build**. `PRAGMA rekey` — works, but rewrites the live ledger in place, so a power cut mid-migration destroys it. |
| How the backup snapshot is taken | `VACUUM INTO` (§8) | The driver's `db.backup()` — it refuses an encrypted source outright. A plain file copy — it omits whatever WAL has not yet checkpointed, which is `src/main/db.ts:127-132`'s original argument for not doing this. |

**One ruling made while writing this, not put to the client:** the no-keystore behaviour above.
The client's deployment target is Windows, where DPAPI is real, so this is not a decision the office
ever meets. It is recorded so the reasoning survives, not because it needed an answer.

---

## 3. The driver

`better-sqlite3` (currently `^11.7.0`) is replaced by `better-sqlite3-multiple-ciphers`, **pinned to
`12.11.1`** — exact, no caret. Version 13.x is compiled against Node 22's N-API and SIGSEGVs under
Electron 33's Node 20. This was verified empirically; it is not a guess and should not be "tidied"
to a newer version without repeating that verification.

**Three build files hardcode the old package name and must move with it.** Missing any one of them
does not fail loudly:

- `scripts/native-abi.mjs:43` — `require.resolve('better-sqlite3/package.json')`, which locates the
  directory whose `.forge-meta` markers get cleared.
- `scripts/native-abi.mjs:83` — `npm rebuild better-sqlite3`.
- The `[native-abi]` log lines, which would otherwise report the wrong module.

If `native-abi.mjs` still points at the old package, `pretest` and `prebuild` rebuild a module
nothing loads, and the app either crashes with a `NODE_MODULE_VERSION` mismatch or — worse — keeps
using the old, unencrypted driver while every test passes. The script should take the module name
from one constant so this cannot drift again.

---

## 4. The key

**Generated** on the first launch of this build, as 32 bytes from `crypto.randomBytes`.

**Stored** wrapped by `safeStorage`, in `userData`, alongside the existing `backup-key.bin` that
`src/main/passphrase.ts` already writes. The wrapping pattern is deliberately the same one
`passphrase.ts:23-61` uses — this is a second use of an existing mechanism, not a second mechanism.

**Used** as the database's raw key. Every connection must issue `PRAGMA key` as its **first**
statement, before `journal_mode` and `foreign_keys`.

**`PRAGMA key` does not fail when the key is wrong.** It records the key and returns; the first read
is what fails. A key check that stops at the pragma therefore proves nothing. Every open must follow
it with a read — `SELECT count(*) FROM sqlite_master` is enough — and treat that read's failure as
"this key does not open this database".

### 4.1 The store must not copy `passphrase.ts`'s ambiguity

`passphrase.ts:35-55` returns `null` both when nothing has been stored and when a stored value
cannot be decrypted, and documents that as deliberate: the two cases cannot be told apart from
there, and re-offering the setup form is a recoverable annoyance.

**That policy is correct for a passphrase and must not be copied for the database key.** The two
absences mean opposite things here:

- **No key stored** → this machine has never run the encrypted build. Generate a key. First run.
- **A key stored but unopenable** → there is a database encrypted under a key this account can no
  longer unwrap. Generating a fresh key here would leave the real ledger sealed and unopenable
  forever, beside a new empty database that looks like the ledger has been lost.

So the key store reports three states, not two: `absent`, `present`, `unreadable`. Only `absent`
generates. `unreadable` is §11's refusal.

---

## 5. Opening the database

`openDatabase` at `src/main/db.ts:137` currently takes a path and immediately issues its pragmas at
`:143-144`. It gains the key as a parameter, and the order becomes:

1. `new Database(dbPath)`
2. `PRAGMA key = "x'<64 hex>'"` — first, before anything else touches the database
3. a read, to prove the key is right (§4)
4. `journal_mode = WAL`, `foreign_keys = ON`, schema, migrate — exactly as today

`openDatabase` is the single choke point: every connection in the app and in the tests goes through
it, which is why the `PRAGMA key` requirement lives there and nowhere else.

It also already accepts `':memory:'` (`db.ts:138`). An in-memory database has no file to encrypt, so
it needs no key, and the existing test fixtures that use one keep working unchanged. The parameter
is required only for a file-backed database.

Opened against a plaintext database, step 3 fails. That failure is not an error to report — it is
how §6 detects that a database predates encryption.

---

## 6. Migrating an existing plaintext database

The office may already have a plaintext `items.db` when this build is installed. It must become
encrypted without any window in which the ledger exists nowhere readable.

**Detection.** SQLite files begin with `SQLite format 3\0`. SQLCipher uses the first 16 bytes of the
file for its KDF salt, so an encrypted database does not. Reading the first 16 bytes therefore
distinguishes them cheaply and without opening anything. Confirmed empirically before this spec was
relied on — see §13.

**The migration, in order:**

1. Create the encrypted file **beside** the plaintext one, under a staging name. Opening it through
   `openDatabase` with the key applies the current schema, so the destination is correctly shaped
   before a row is copied into it.
2. Open the plaintext database with **no key**, `ATTACH` the staged file `AS encrypted KEY "x'…'"`,
   and copy `INSERT INTO encrypted.items SELECT * FROM main.items`. The plaintext side is read-only
   for the whole operation. `items` is the only table that exists when this runs — `AUTOINCREMENT`
   carries its sequence across with the explicit ids, so there is no separate sequence to fix up.
3. **Verify by reopening the staged file with the key and reading a row.** Not by checking that the
   copy returned — a written file is not a readable one.
4. Swap it in with the staged-write → `fsync` → atomic `rename` shape that `restoreBackup` already
   uses at `src/main/backup.ts:347-378`. This is the third use of that pattern; it is the pattern
   because a half-written database under the real filename is worse than no migration at all.
5. Delete the original and its sidecars **only after** the rename succeeds.

**The sidecars are the trap in step 5.** The plaintext database is in WAL mode, so `items.db-wal`
and `items.db-shm` sit beside it holding committed pages. Renaming the encrypted file over
`items.db` leaves them in place, and the next open finds a plaintext write-ahead log attached to an
encrypted database. Closing the plaintext connection first removes them; the migration deletes both
by name anyway rather than trusting that it did.

**Why a copy and not `PRAGMA rekey`.** `rekey` encrypts the existing file in place, in one pragma,
and it works — it was probed and it does. It is rejected because it rewrites the live ledger
page by page, and a machine that loses power part-way through is left with a half-encrypted file and
no readable database at all. The office has no server and no UPS, so that is a condition to design
against rather than an unlikely one. The copy keeps the plaintext original intact
and untouched until an independently verified encrypted replacement exists on disk.

If any step fails, the plaintext database is left exactly where it was and the failure is reported.
The app must never reach a state with neither a readable plaintext database nor a readable encrypted
one.

**This runs once, on the host, and it does real work** — see §9.

---

## 7. Bill images

Images are encrypted with AES-256-GCM under a key **derived from** the database key via HKDF-SHA256
with a fixed label. scrypt would be wrong here: the input is already 32 random bytes, so a slow KDF
buys nothing and costs on every image view.

**On disk** each file becomes `iv | tag | ciphertext`, keeping its `<uuid>.<ext>` filename so the
extension whitelist at `src/main/bills.ts:12` still identifies the type. The database column
`bill_image_path` still holds a bare filename and no schema change is needed.

**Serving to the renderer.** Today `protocol.handle` at `src/main/index.ts:51-63` returns
`net.fetch(pathToFileURL(...))`, streaming the file straight off disk. An encrypted file cannot be
streamed, so this handler becomes read → decrypt → return the bytes with the right content type. The
`bill://` URL, the CSP entry at `src/renderer/index.html:8`, and `billImageUrl()` at
`src/renderer/src/lib/api.ts:66-69` are all unchanged: the renderer keeps asking for an image by
name and keeps getting one.

The existing path-safety gate (`isSafeImageName`, `index.ts:56-58`) stays exactly where it is, before
any decryption.

**Migration** covers existing images in the same one-time pass as §6: read, encrypt, write to a
temporary name, rename over the original.

---

## 8. The backup container

Umbrella §10 already says the container carries the database key. Two changes make that true.

**The key travels as a member named `db-key.bin`**, encrypted under the passphrase like every other
member. It sits beside the existing `items.db` (`DATABASE_MEMBER`, `src/main/backup-format.ts:31`)
and the `bills/<name>` members.

**The container version becomes 2, and the reader's version check must change with it.**
`readContainer` at `src/main/backup-format.ts:147-151` currently refuses anything that is not exactly
version 1:

```js
if (version !== VERSION) {
  throw new Error(`That backup was written by a different version of the app (format ${version}).`)
}
```

Left as-is, bumping the version would make **every backup the office already holds** fail to restore,
with a message telling them it came from a different version of the app. A backup that cannot be
read is the one failure this system is built to prevent, so the check becomes:

- **`version < VERSION`** → accepted. A v1 container is a plaintext database and no key member; there
  is nothing to re-wrap, and it restores exactly as it does today.
- **`version === VERSION`** → accepted.
- **`version > VERSION`** → refused, with a message that says the backup was written by a **newer**
  version of the app and this copy needs updating. Today's wording does not distinguish older from
  newer, which is a small thing to fix while the line is being changed.

**The snapshot must stop using `db.backup()`.** Probed: `db.backup()` does not merely fail to
preserve encryption against an encrypted source, it refuses outright — `backup is not supported with
incompatible source and target databases`. `snapshotTo` (`src/main/db.ts:214-215`) is that call and
nothing else, so spec 1's entire snapshot path stops working the moment this spec lands. It is
replaced by `VACUUM INTO`, which was probed against an encrypted source in WAL mode under a live
`-wal` file: it captured every committed row into one self-contained file, encrypted, readable with
the key, and with no `-wal` beside it.

That preserves the reasoning `src/main/db.ts:127-132` already gives for not copying the file by
hand — a file copy under WAL omits whatever is not yet checkpointed — and it retires a leak rather
than creating one. `backup.ts:159` and `backup.ts:301` both record, correctly today, that the scratch
snapshot is *a plaintext copy of the whole ledger* sitting in `tmpdir()`. Under this change it is
encrypted, and both comments become wrong and must be corrected with it.

`VACUUM INTO` carries three constraints the plan must respect, all probed: it refuses a destination
that already exists (`output file already exists`), it refuses to run inside a transaction, and the
destination's directory must exist. The scratch path is already unique per run
(`backup.ts:282`), so only the transaction case is a live hazard.

**Restore** writes the database member as it does now, and additionally, when a `db-key.bin` member
is present, re-wraps that key under the **restoring machine's** keystore. That is the whole reason
the key is in the container: the cold spare of umbrella §11 has a different keystore and could not
otherwise open what it restored.

---

## 9. What the office sees

**A one-time securing step on first launch of this build.** Encrypting a database and every image is
not instant, and on a machine holding a year of bills it will not be. It runs once, on the host, and
it must announce itself rather than look like a hang. This is the whole of the new first-run UI.

**One line on the backup card** stating the current encryption state, sourced from the same
`readStatus()` that already feeds the card. A security measure that fails silently is worse than one
that is absent, because the office will believe it is covered — which is precisely the failure
umbrella §10 records for a silently-failing backup job. The three states are:

- **Encrypted** — key present and opens the database.
- **Not yet encrypted** — a plaintext database is present and the migration has not run or did not
  complete.
- **Key unreadable** — §11's refusal, with restore-from-backup as the offered action.

**No new screen for ordinary use.** The report window, the ledger, and the item form are untouched.

---

## 10. Testing

The umbrella spec's §14 approach stands. The distinction below matters more than the count, because
**this step is far harder to test honestly than step 1 was**, and a green suite must not be read as
covering what it cannot.

**Covered by tests, against the real driver, through the `pretest` ABI hook:**

- A database opened with its key reads and writes; opened with a wrong key, the read in §5 fails.
- **`PRAGMA key` alone does not detect a wrong key** — asserted directly, because a check that
  passes with the wrong key is worse than no check, and this is the single easiest mistake to make
  in this step.
- An existing plaintext database is migrated: after the pass, it opens with the key, its row count
  is unchanged, and it no longer begins with the SQLite magic bytes.
- **The migrated database's sidecars are gone.** A migration that renames the encrypted file over
  `items.db` while leaving the plaintext `-wal` and `-shm` beside it passes every other assertion
  here and is still broken, so the absence of both files is asserted by name.
- A failed migration leaves the plaintext database readable and unmodified, and leaves no staged file
  behind.
- **`snapshotTo` produces an encrypted file.** The snapshot does not begin with the SQLite magic
  bytes, opens with the key, and **fails to open without it** — the last of those being what
  distinguishes a real snapshot from a plaintext copy that merely has a `.db` extension. This is the
  test that would have caught the `db.backup()` failure, and it is the one that catches a later
  refactor back to a file copy.
- Images round-trip through encrypt → decrypt, and an encrypted image file does not contain its
  plaintext bytes.
- The container gains a `db-key.bin` member and restores it.
- **A v1 container still restores** — built by writing a v1-shaped container in the test, since no
  v1 writer will remain in the tree. Without this test the §8 compatibility claim is an assertion.
- A version-3 container is refused, and the message says "newer".

**Covered by the smoke harness** (Linux, through the §11 hatch): the app starts with encryption on,
the `bill://` protocol still returns image bytes after the handler is rewritten, and the backup card
reports the encryption state.

**NOT covered, and this must be stated rather than implied:**

- **That DPAPI actually protects the key on Windows.** Every test here runs on Linux, where
  `safeStorage` is a hardcoded-key fallback. The keystore is faked in tests and bypassed in smoke.
  The Windows behaviour rests on `safeStorage`'s own contract, not on anything this repo verifies.
- **Performance on the office's real ledger**, encrypted. A year of bills and images on real
  hardware is the only measurement that counts, and it happens at the release rehearsal.
- **The real upgrade path on a real installation** — installing this build over the previous one on
  the host, with real data. That is a rehearsal task for the client, like step 1's restore rehearsal.

---

## 11. The two refusals

Two situations end with the app not opening the database. They are kept separate because they mean
opposite things and offer opposite actions, and collapsing them into one "cannot open" path is how
§4.1's mistake would get made.

**No keystore** — `safeStorage.isEncryptionAvailable()` is false. Nothing has been encrypted yet and
nothing is at risk beyond the app not running. It refuses and says why. On the Windows target this
never fires.

**A key that cannot be unwrapped** — a key is stored and `safeStorage.decryptString` throws: a
different Windows account, a rebuilt profile, a data folder moved between machines. The database
behind that key is **intact**, so the refusal must not generate a replacement key (§4.1) and must not
delete the unopenable one — if the account is ever restored, so is the ledger. Per the client's
decision (§2) the only action offered is **restore from backup**.

**The hatch, which applies to the first case only.** It exists so the Linux smoke harness can cover
this step at all, and it is gated on **`app.isPackaged === false`** as well as an environment
variable. Both conditions are required, so the hatch is physically absent from the installer the
office receives: a packaged build cannot reach it whatever the environment says. There is
deliberately no hatch for the second case — an unopenable key is a real state, not an environment
problem, and a way past it would be a way past the machine-binding.

This is the one deliberate weakening in this spec, it is test-only, and it belongs in the release
checklist to confirm it is still gated.

---

## 12. Out of scope

- **Re-keying the database.** YAGNI until something needs it.
- **Encrypting anything else on disk.** `settings.json` holds a folder path and a retention count.
  The audit log lives in the encrypted database and is covered by it.
- **Secure erasure of the pre-migration plaintext file.** Deleting it is what this step does;
  overwriting is unreliable on the SSDs the office will have, and claiming otherwise in the UI would
  be a lie.
- **The backup passphrase's own storage**, which is step 1 and stays step 1.
- **Client machines**, which hold no ledger data and so need no key — that is step 4.
- **TPM or Windows Hello binding** beyond what DPAPI gives.

---

## 13. The empirical questions, settled

All three of this spec's empirical questions were probed on 2026-09-21 against
`better-sqlite3-multiple-ciphers@12.11.1` before the plan was written. The probes are throwaway and
live outside the repo; what follows is what they settled.

- **Does `db.backup()` preserve encryption? SETTLED — the question was too narrow.** It does not
  preserve it; it refuses the operation entirely against an encrypted source. Answered in §8, which
  replaces it with `VACUUM INTO`. The migration mechanism originally specified here — `ATTACH` plus
  `SELECT sqlcipher_export(…)` — **was also wrong**: this driver build does not ship
  `sqlcipher_export` at all (`no such function`), and reports nothing for `PRAGMA cipher_version`.
  It is a stripped amalgamation. §6 was rewritten around a verified copy, and the `PRAGMA rekey`
  alternative that does work is rejected there with its reason.
- **Does the 16-byte header check of §6 behave as expected? YES.** A plaintext database begins with
  `SQLite format 3\0`; an encrypted one does not, and its first 16 bytes are the KDF salt. Detection
  as §6 describes it is sound, and the fallback of probing by attempting an unkeyed open is not
  needed.
- **The exact environment variable name** for §11's hatch, settled in the plan.

One further finding, recorded here because it shaped §6 rather than because it is open: `PRAGMA
rekey` on a plaintext database does encrypt it in place, in a single pragma, and the result reads
back with the key. It was the obvious mechanism and it was rejected on the load-shedding risk that
§6 names, not on capability.
