Keep the exact adapted source commit with every backup. The ordinary Purse
archive preserves purchasing records and evidence, including requests and
revisions, decisions, orders, receipts, invoices, original upload bytes, import
history, business configuration and purchasing grants. Download reports or
accounting CSVs separately when you need flat files for another system.

## Back up

Pause purchasing activity. If you use protected supplier values or sensitive
matching, download the encrypted supplement described below while the app is
running. Then stop the local server and export the ordinary archive.

```sh
# Stop whichever local server is running.
rer dev --stop
# For preview, use rer preview --stop instead.
rer export --output exports/installation.rer
git rev-parse HEAD
```

Copy the archive and record the adapted commit in private backup storage. Have
each user record the names, filters and groupings of any private saved views
they want to recreate. They can read their own definitions from
`GET /api/purse/saved-reports` while signed in. Keep any such copies private.
Purse accepts output paths under the checkout's `exports/` directory or
absolute paths outside the checkout. Private settings, sign-in accounts and
sessions, local mail, provider credentials, integration tokens and live
supplier links stay with the installation. Retain the stopped `.wrangler/state`
and private `.dev.vars` separately when you need to recover that same local
installation with its credentials. Keep those copies private.

### Protected supplier data

Tax IDs, bank values and sensitive supplier matching data are excluded from the
ordinary archive. If you use them, also download the **Encrypted protected
archive** supplement as the current owner in Settings. Keep purchasing and
supplier edits paused between the two exports. Keep the encrypted supplement
with the ordinary archive and store its passphrase separately. Purse cannot
recover a lost passphrase. Backups made before the legacy invoice evidence
migration can still contain the old matching key. Keep them private.

The supplement needs fresh native owner proof. In a mail-enabled installation,
use the panel's reauthentication button and confirm the email in the same browser.
Local dev suppresses mail. For a disposable local rehearsal, owner-side tools can
use the existing loopback CLI proof flow described in the repository's
`src/modules/operator-auth/README.md`. A dev persona session by itself lacks
that proof. Local setup generates the destination's own managed key. The supplement
retains encrypted values and matching data without carrying the source key or
its reveal authority.

## Restore

Use an empty checkout of **the exact adapted source commit** that made the
archive. Install dependencies and run setup first with the new installation
owner. Keep its business tables empty and its runtime stopped. Place the
private archive under its `exports/` directory. If the original is also on
this computer, choose an unused port for the destination.

```sh
rer install
rer setup --owner-email you@example.com --port 8793
rer import --input exports/installation.rer --journal exports/installation.rer --yes
rer dev
```

Add `--journal` to the generic restore command printed after export. The
command above assumes this is the latest completed source backup. If
restoring an older file, set `--journal` to the newest archive **from the same
installation** so a later erasure can block the restore. When no journal is
available, the empty destination's owner can acknowledge unverified erasure
history in Settings with fresh native proof. Stop the server and retry the same
import after acknowledgment. The restore report records that limitation.

Purse stages the archive and validates integrity, purchasing links, amounts and
originals before applying it. A failed validation leaves business records
untouched. The import refuses a destination that already has business records.

If you made a protected supplement, restore it now from **Encrypted protected
archive** in Settings, using the new owner's fresh native proof. Do this before
changing suppliers, entering protected values or initializing the supplier
matching key. Reconcile the protected supplement separately from ordinary
archive counts.

## Verify the recovered installation

- Compare record counts and current revisions, open representative requests and
  orders, and compare the bytes of a known original download. Check your
  configured forms and policies. Re-export from the destination.
- Private saved report definitions remain in the archive under their original
  native identities. Have each reprovisioned user recreate their own views
  in Reports. For automation, send just `{name,filters}` to
  `POST /api/purse/saved-reports` in the user's current same-origin session.
  The new view is evaluated against their current grants.
- Review retained purchasing grants by email before inviting or reprovisioning
  native accounts. See [Set up your business](/docs/set-up). Test a narrow
  member's allowed and refused actions in a separate session.
- Amend and approve any prepared order again under current identities before
  issuing it. Earlier decisions remain evidence.
- To continue an imported batch, the destination owner chooses **Take custody
  of restored batch** in Imports. See [Move in from CSV](/docs/move-in).

After the restore checks pass, you can update the recovered checkout in place
and export it again. The repository's `UPGRADING.md` walks through merging a
seed release into adapted source.
