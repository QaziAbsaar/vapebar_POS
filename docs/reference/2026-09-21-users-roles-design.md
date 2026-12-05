# Bill Manager — Users, Roles and Approval Design Spec

**Step 5 of 5** in the multi-clerk programme. The umbrella spec is
`2026-09-21-multi-clerk-design.md`; where this document and that one disagree, that one is
authority and this one is wrong.

This spec is written **ahead of its build step**, deliberately. Steps 2, 3 and 4 come first. The
decisions below are cheap to record now and expensive to reconstruct later, and one of them (§9)
changes what step 3 has to create. The concrete component tree is *not* fixed here — it is pinned in
step 5's implementation plan, against whatever step 3's shed home screen actually leaves behind.

---

## 1. Purpose

Give every machine a login page, give the head clerk the screens that go with being the admin, and
define the account and session model the rest of step 5 (roles, approval, audit) is built on.

§5 already fixes the roles and §7 the audit log. §12 already specifies the approval list. This spec
covers what none of them do: **how a person becomes a session, and who may change an account.**

---

## 2. What this spec decides

Settled with the client on 2026-09-21. Each is a choice between alternatives that were all
defensible; the reasoning is recorded because the rejected options will look reasonable again in six
months.

| Decision | Chosen | Rejected, and why |
|---|---|---|
| Where login appears | **Every machine, including the host** | Making the host special: §4 says the host is "a machine nobody uses for anything else", which left it unclear where the admin sits. Treating every machine identically removes the question — role decides what you see, not which machine you are on. |
| Session lifetime | **Re-login on every app start** | Once-per-day (a machine left open stays open to whoever sits down); stay-logged-in until logout (directly weakens constraint 3); an idle lock was offered and not taken. Load shedding works *for* this choice: an outage locks every machine. |
| Locked-out admin | **Documented procedure run physically at the host** | A written-down recovery code (a second unrecoverable secret, and §10's passphrase is already one); a second admin account (more concentration of power than §5's accepted risk covers); no recovery at all (one forgotten password ends account management permanently). |
| Admin's landing screen | **A dashboard** | The shed home (the admin's two most-used powers — approving and managing — hidden behind navigation); straight to the approval list (a detour every time the admin wants to enter a bill). |
| Sequencing | **§13's order stands; steps 4 and 5 are ONE release boundary** | Pulling accounts into step 4 (reorders approved work; roles need something per-role to act on, dragging part of step 3 forward); merging 4 and 5 into one cycle (the largest spec in the programme, longest wait to anything multi-machine). **The obligation this creates: do not cut a release tag between step 4 and step 5**, or the office receives a LAN server that cannot identify who connected. |
| Clerks changing their own password | **Yes** | Admin-only: every forgotten password becomes a trip to the head clerk, who is one person and has approving and reporting to do. |
| Profile name | **A `full_name` column, separate from `username`, clerk-editable** | Reusing `username` as the editable name: historical audit entries keep the old name, so the trail stops being searchable, and a clerk who changes it must remember the new one or cannot log in. |

**Minimum password length: 8.** The backup passphrase stays at 12. The two are not the same kind of
secret — the passphrase is the whole ledger's key, held forever, and losing it loses everything,
whereas a user password sits behind a login that only runs on office machines on a LAN with no
internet exposure, and protects one clerk's view rather than the ledger. 8 rather than 12 is a
deliberate concession to §3.4 (non-technical users) and to the consequences of the session decision
above: a clerk types this several times a day, every day, forever. A minimum that produces sticky
notes under keyboards is worse security than a shorter one that does not. **Reversible**: lowering
it never invalidates an existing password, so this is a one-line constant if it proves wrong.

---

## 3. Sessions and authentication

**The session lives in the main process, in memory only.** This is not a preference, it is forced by
the architecture: each `BrowserWindow` gets its own renderer instance and its own `window.api`, so a
session established in the main window is not known to the report window or to any future window.
The main process is the only shared, trusted place to hold it.

**Sessions on the wire.** On a client machine, the main process holds a session but is in no position
to validate it — the host holds the accounts. So the host issues one on successful login: 32 random
bytes from `crypto.randomBytes`, opaque, held in the host's memory and mapped to a user id and role.
The client's main process keeps that token in memory and attaches it to every request. Nothing is
persisted on either side.

The token is opaque rather than a signed claim about the user, so there is nothing in it to read out
or forge into. It travels only inside the pinned TLS connection of §4.

Three consequences, all of them intended:

- A client app that is closed and reopened has no token, so it shows the login page. That is the
  session decision, arriving for free rather than by enforcement.
- **A host restart invalidates every session at once**, including for clients that stayed open. After
  load shedding, every clerk logs in again. This follows from holding sessions in memory, and it is
  consistent with the chosen lifetime — but it is worth stating plainly, because it is the one case
  where a clerk is asked to log in without having touched their own machine's power.
- The host re-resolves the token to a user on **every** request. There is no "logged in" flag
  anywhere that outlives a single request.

**The renderer never holds a session it can assert.** After login the renderer learns what it is
allowed to *show*; every IPC handler that touches a bill, a user or a shed re-checks the session
itself. §14 already requires this — *"Permission rules are tested at the host, not the UI."* The
login page is a doorway, not a lock. The lock is behind every door.

**Nothing is written to disk.** No token, no "remember me", no session file. This is what makes
"re-login on every start" true rather than aspirational: there is nothing to steal and nothing to
replay. Closing the app ends the session, and so does a power cut.

**Password storage.** scrypt, as §6 specifies, with the parameters stored *in* the hash string:

```
scrypt$N$r$p$<salt-b64>$<hash-b64>
```

Storing N, r and p per-hash — rather than as a compile-time constant — is the **opposite** of the
decision taken for the backup container in `2026-09-21-encrypted-backup.md`, and the difference is
the failure mode, not the primitive. There, raising the work factor after release would change the
key derived from an unchanged passphrase and salt, stranding every backup already in the folder, so
it had to be fixed in code. Here, raising it is free: an old hash carries its own parameters, is
verified with them, and is rehashed at the user's next successful login. Passwords written down
correctly once can rise with the hardware; backups cannot.

Verification is a constant-time comparison (`crypto.timingSafeEqual`). Hashing uses `node:crypto`,
which has scrypt built in — **no new dependency**.

**Failed logins are recorded**, per §7. This matters more than it reads: a run of failures against
one account is the only signal this system will ever produce that someone is guessing.

**The login page gives nothing away.** A wrong username and a wrong password produce the identical
message, so the page cannot be used to enumerate which accounts exist. No password hints, no
"did you mean", no indication that an account is deactivated versus nonexistent.

---

## 4. Screens

**The rule: the hash picks which window, React state picks which screen within it.** `#report`
already means "this window is the report window", set at window creation by `loadRenderer`. Using
hashes for in-app navigation would conflate two different things, so login, dashboard, ledger and
manage are screen state.

The app currently has **no routing at all** — `src/renderer/src/main.tsx` makes exactly one branch,
on `window.location.hash === '#report'`. This work introduces the first real screen switch.

```
main.tsx ──hash #report?──▶ ReportWindow      (no login UI; its IPC calls are session-checked)
             │
             └──▶ Root   session state lives here
                    ├── no session ──▶ Login
                    └── session ─────▶ AppShell (shared header + role-nav)
                                         ├── Dashboard    admin lands here
                                         ├── Ledger       clerk's home
                                         ├── Approvals    admin
                                         └── Manage       admin: users + sheds
```

**`AppShell` is the one refactor folded into this work.** The header is currently copy-pasted twice —
`App.tsx` draws its own, `ReportWindow.tsx` re-implements it by hand with a comment saying it is
"headed the same way so the two read as one app". The admin's navigation has to live in the header,
and without extraction that navigation would exist in the header markup of whichever screen happened
to be open. The existing two copies are the argument for extracting, not the target of the work.

**The report window gets no login page.** It is opened by someone already logged in; a second prompt
for a date-range dialog would be absurd. Its IPC calls are session-checked in the main process like
everything else, so a report window that outlives its session fails closed rather than showing the
ledger to whoever is standing at the machine.

**A caveat on the tree above.** Step 3 restructures `App.tsx` — the shed home screen arrives there,
and the "Ledger" node above becomes a shed-picking screen first. The *decisions* in this spec do not
depend on that. The concrete component tree does, which is why it is pinned in step 5's plan rather
than here.

---

## 5. The management page

§5 fixes the scope: *"Manages user accounts and the shed list."* Nothing else. Two tabs.

**Users**

| Action | Notes |
|---|---|
| Create | username, display name, role, initial password. The admin sets the password and tells the clerk — §3.4 says clerks are not technical, so there is no invite flow, no email, no self-registration. |
| Change role | clerk ↔ admin |
| Edit display name | the admin may correct anyone's |
| Reset password | the admin's answer to a forgotten password |
| Deactivate | `active = 0` |

**No delete.** §6 gives sheds an `active` flag with the comment *"retired sheds hide, they do not
delete"*, and users carry the same column. A deleted user would orphan every bill they created
against the `created_by` foreign key and punch a hole in the audit trail, which is what §7 exists to
prevent.

**Sheds:** add, rename, retire — same shape, same `active` column, `name` unique per §6.

**Three rules, writing them in:**

- **The last active admin cannot be demoted or deactivated.**
- **An admin cannot demote or deactivate themselves.**
- **A deactivated clerk's bills remain**, visible to the admin and counted in the totals.
  Deactivation stops someone logging in; it does not rewrite the ledger.

The first two exist because a locked-out admin now costs a trip to the host machine to fix. Refusing
the action that creates the situation is cheaper than the procedure that repairs it.

**Usernames are unique and compared case-insensitively.** `Ahmed` and `ahmed` are the same account —
non-technical users will not reliably remember how they capitalized it, and the alternative is an
account that exists but cannot be logged into.

**Enforced in the schema, not in application code:**

```sql
username  TEXT NOT NULL UNIQUE COLLATE NOCASE
```

The collation is load-bearing. SQLite's default `UNIQUE` on a TEXT column uses BINARY collation and
is therefore **case-sensitive**, so the rule above would be true of the login check and false of the
table: `Ahmed` and `ahmed` would both insert cleanly and become two accounts, which is precisely the
failure the rule exists to prevent. Putting `COLLATE NOCASE` on the column makes uniqueness and
lookup both case-insensitive, and keeps the name as the admin typed it rather than storing a
lowercased copy.

`NOCASE` folds ASCII only. That is sufficient for the Latin usernames this office will use; it would
not be, if usernames were ever entered in Urdu script.

Every change is audited per §7: acting user, timestamp, before/after JSON.

---

## 6. Profile

Every user, clerk and admin alike, reaches their own profile and may change **their password and
their display name**. Nothing else. In particular a user may not change their own role, reactivate
themselves, or change their own username.

Changing a password requires the current one, so a session left open on an unattended machine cannot
be used to lock the owner out of their own account.

---

## 7. Lockout recovery

A documented procedure, run **physically at the host machine**, resets any account's password
including the admin's.

This is security-neutral rather than a loophole. §9 makes the database key machine-bound in the OS
keystore, so anyone who controls the host machine can already read the entire ledger by other means.
The procedure adds no exposure that physical control of the host did not already grant.

**The constraint that keeps it safe: it must not become a network-accessible endpoint.** If an IPC
or HTTP route ever resets a password without a live admin session, the lockout problem will have
been solved by handing the ledger to anyone who can reach the host. This is the one place to push
back hard if the design drifts.

---

## 8. Data model changes to §6

```sql
ALTER: users gains
  full_name  TEXT NOT NULL     -- display name; bills and the audit log show this
```

Everything else in §6's `users` table stands: `id, username, password_hash, role, active,
created_at`.

---

## 9. A dependency this design exposes: step 3 must create `users`

**§13 step 3 as written is not buildable.** §6's `bills` table carries
`created_by INTEGER NOT NULL REFERENCES users(id)` — a hard foreign key — and the migration note
says each existing `items` row becomes a bill *"owned by the bootstrap admin"*. But §13's step 3
reads: *"The bill becomes a document. Header plus line items, sheds, the shed home screen, the
multi-item form, and the migration of the existing `items` table."* No users, and no admin.

So **step 3 must create the `users` table and a bootstrap admin account**, and §13 should say so.
Step 3's migration cannot run otherwise: there is no `users` row for the migrated bills to reference.

**Consequence for `full_name`:** the column must be decided before step 3, not step 5. It has been
(§8). If it were added at step 5 instead, it would need a second migration against a table that by
then holds real accounts.

This changes *when* two things are created, not *what* is built.

---

## 10. Testing

The §14 approach stands: Vitest for pure logic, an integration layer against a real SQLite file, and
the smoke harness for the built app.

- **Hashing and verification are unit-tested** against a real scrypt call: a correct password
  verifies, a wrong one does not, and a hash carrying *old* parameters still verifies under them
  (which is what makes the rehash-on-login path safe to add later).
- **Permission rules are tested at the host, not the UI** (§14). A clerk attempting to read another
  clerk's bill, or reach an admin-only handler, must be refused *by the main process* — a
  renderer-side check proves nothing, because the renderer is the untrusted side.
- **A session does not survive a restart.** Tested by asserting the main process reports no session
  on a fresh start, not by reading the UI.
- **A host restart invalidates tokens held by clients.** Tested at the host: a token issued before a
  restart is refused after it, with no reliance on the client noticing.
- **A request with no token, a malformed token, or another user's token is refused by the host** —
  three separate cases, because a handler that forgets to resolve the token at all would pass a test
  that only checks a *wrong* one.
- **Usernames differing only in case collide in the schema.** Asserted by attempting the second
  insert and expecting a constraint failure, not by checking the login path — the point of
  `COLLATE NOCASE` is that the table refuses it, and a test that goes through the application would
  pass even with the collation missing.
- **The last-admin and self-demotion rules are integration-tested** — they are refusals, and a
  refusal that is never exercised is indistinguishable from a missing one.
- **The login page's failure messages are asserted identical** for unknown user and wrong password.
- **The smoke harness drives the login gate**: a wrong password is refused and says so, a correct one
  reaches the app, the admin's dashboard renders, and a clerk sees no `Manage` navigation. The
  backup work established that the harness can reach this class of thing and vitest cannot
  (`environment: 'node'`), so this is the natural home for it.

---

## 11. Out of scope

Carried from §15 of the umbrella spec and unchanged: cloud backup, replication or sync, a browser or
web client, a hot-standby replica, multiple offices, mobile. Additionally out of scope here:

- Self-registration, email, password reset by link — §3.4, and there is no internet.
- A second admin account as a matter of policy; §5's single-admin concentration stands as an
  accepted risk.
- Password expiry and forced rotation. For a non-technical office this produces predictable
  incrementing passwords, which is worse than a long-lived one.
- Per-clerk preferences beyond display name and password.

---

## 12. Open items

- **Whether the department wants a stated password policy in writing.** Not a blocker; the minimum
  length is a constant.
- ~~**§13 and §6 need the amendment in §9** before step 3 is planned.~~ **DONE**, committed as
  `fd1a190`. §13 step 3 now creates the `users` table and a bootstrap admin; §6 carries `full_name`
  and `COLLATE NOCASE` on both `username` and `sheds.name`; and §13 carries the new obligation that
  **steps 4 and 5 are one release boundary** — no release tag between them.
- **The dashboard's contents** are settled in outline (pending bills across all clerks and sheds,
  recent activity, backup state) but its exact layout is not, and belongs with the screens work at
  step 5. `backupStatus` already exists on the API surface, so the backup half needs no new IPC.
