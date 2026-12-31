# Upgrade an existing Purse installation

## From 0.2.7 to 0.2.8

Stop the runtime and keep a private backup of the current data, settings and matching source. Use the signed 0.2.8 release and its pinned rer 0.2.245. No migration is needed.

In Catalogue, open Stockroom consumables and choose **Record count / edit**. Under **Edit stockroom item**, check the preferred catalogue item and location against the shelf. A closed request beside it can still name earlier goods. Recount any shelf reused before the upgrade, even if it shows a count. Saving a different item or location now clears the count. A label change keeps it. A low count can create a draft, so check its lines before submitting.

To return, stop writes and keep all current data, settings and later work. Test signed [v0.2.7](https://github.com/just-every/run-purse/releases/tag/v0.2.7) first on an isolated copy of the stopped installation with delivery disabled. Check recent counts, requests and history before switching back. On 0.2.7, recount after every item or location change. Never rewind the data or import a 0.2.8 export into 0.2.7.

## Earlier upgrades and archive recovery

Stop the runtime with `rer dev --stop` or `rer preview --stop`. Before updating,
keep a private backup of the prior checkout, its settings and `.wrangler/state`,
including an export made with `rer export --output exports/pre-upgrade.rer`.
The repository has been renamed; package, project, edition, Worker, D1 and
archive-product identities are unchanged. No repository switch record is needed.

Install the pinned command with `npx -y @runeditrun/rer@0.2.19 cli install`, then
run `rer install` and `rer setup` in the existing checkout. Setup preserves the
saved owner, origin, private settings and purchasing data. The original eleven
migration files are immutable; migrations 0012–0020 append current Base auth,
dependency, erasure and import-kit bookkeeping. They enable no external provider by default.
Complete the ordinary sign-in and purchasing checks before reopening work.

Current exports use Base's version 2 format, which authenticates the manifest as
well as content. Export again from the upgraded original installation with
`rer export --output exports/upgraded.rer`. Test restoration into a separate,
empty installation before considering the backup usable. Purse's staging
validator still checks domain links, approved terms, arithmetic and attachment
bytes before Base's atomic apply. Local restored-import custody is not exported;
the new owner explicitly claims restored batches in Imports.

A pre-upgrade export restores only with the Purse release that made it. Restore it
into an empty installation of that release, upgrade that installation’s source
in place, run `rer install` and `rer setup`, then export again. Keep the original release
and private export until recovery is verified. Never import an older release’s
archive directly into the current release.

Provider deployment remains a separate owner action.
