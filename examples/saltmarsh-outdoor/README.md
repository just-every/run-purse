# Saltmarsh Outdoor Co.

Saltmarsh is an invented online outdoor-gear retailer. Its six-person Biddeford,
Maine warehouse needs cartons, paper tape and shelving consumables. E-commerce
purchases for the Portland office are separate.

[settings.json](settings.json) records the business choices. Apply them through
Purse's setup answers, Business settings, Category forms, People and Approval
policies. The example uses existing extension points and needs no business
changes to app code, migrations or Base. The generic seed does not load these
files automatically.

## Set up a disposable local copy

From a checkout with dependencies installed, write a private, checkout-relative
answers file. The example's email is for local use.

```sh
mkdir -p .cache
(umask 077; node --input-type=module -e '
  import { readFileSync } from "node:fs";
  const { branding } = JSON.parse(readFileSync("examples/saltmarsh-outdoor/settings.json"));
  console.log(JSON.stringify({ ...branding, OWNER_EMAIL: "owner@example.test" }));
' > .cache/saltmarsh-answers.json)
rer setup --answers .cache/saltmarsh-answers.json --non-interactive --port 8792
```

The setup answers set the deployment name and marsh-green accent. Confirm those
on the installed Lobby and sign-in page. The workspace shows the business name
after saving **Business and authority**. The new requester-facing form is called
**Restock the Biddeford warehouse**. Seed/product labels and public seed docs
remain Purse.

Setup writes the tracked `src/branding.json` on these releases. In a local
rehearsal, keep the generated file until the checks pass and then restore the
seed version before committing to the seed. In a business source branch, you
can choose to retain your own branding file with the adapted source.

## Apply and exercise the configuration

For the manual exercise, start the disposable copy with `rer dev`.

- In **Business and authority**, enter the business values from
  `settings.json`. Use one location per line and enter the Maine timezone.
- Use [the People and capabilities guide](../../docs/set-up.md) to add Casey
  as a requester for Fulfillment at Biddeford on Warehouse operations only.
  Leave department purchases off. Add Morgan as an approver and configure the
  warehouse policy with the USD 750 authority limit and USD 4,500 budget.
- Publish the category form with the listed defaults and set **Required
  filename contains** to `supplier-quote`. It requires a quote on requests
  raised through this form. The check matches the filename substring and
  holds submission until a matching file is attached.
- As requester, use **Purchase by category** to draft a carton restock.
  Confirm the missing-quote refusal before attaching a quotation named
  `supplier-quote.txt` and submitting. Approve as the separate approver.
  The category is visible on the request card. In **Search**, put
  `Warehouse supplies` in **Coding or project**. In **Reports**, filter and
  group by the category, save the view and export CSV as owner.
- In Casey's separate session, confirm that the restock is readable. Search
  for a Portland office purchase and try writing an out-of-scope request or
  recording an approval. Business Settings controls are owner-only.

The scripted exercise configures and checks a fresh disposable installation.
Use the installed Playwright Chromium or set
`PURSE_CHROMIUM_EXECUTABLE_PATH` to your Chromium executable. For offline
test data, start the disposable server with `RER_SERVER_JOURNEY=1 rer dev`.
If it's already running, stop it with `rer dev --stop` first so the new launch
picks up the setting. This uses Purse’s synthetic screening fixture in dev
only. Use the ordinary runtime for real suppliers and review their actual
screening results. Run `seed` once, then use `check` to verify retained data
after an upgrade or restore. The exercise uses the same local personas as
`rer dev --as` and keeps their sessions in separate browser contexts.

```sh
node examples/saltmarsh-outdoor/exercise.mjs seed . 8792
node examples/saltmarsh-outdoor/exercise.mjs check . 8792
```

## Rehearse recovery

Stop the runtime and follow [Backup and restore](../../docs/backup-and-restore.md).
Use a fresh checkout of the exact adapted commit and a different local owner
and port. Reapply setup branding if it lives in your private answers rather
than your business source. Supply the same archive as the erasure journal
when it is the latest one. Run the `check` exercise against the new port.
It checks the scoped requester, quote bytes, decision, category search and
warehouse spend. Saved definitions retain their source principal in the archive.
After comparing the restore with its source, run `recover-view` in place of
`check` to save the recipe from `settings.json` under the new owner and verify
its CSV. This uses synthetic data and needs no protected supplier supplement.

Use [UPGRADING.md](../../UPGRADING.md) to merge a release tag in that restored
checkout. Keep the archived business configuration in the database and run
`check` again after setup. Export and verify a fresh restore of the upgraded
source before switching the working installation.

The release drill used `v0.2.0` and `v0.2.1`. Keeping the example configuration
in its own directory let it merge cleanly. A local package version stamp
deliberately overlapped the release's version bump and conflicted in
`package.json` and the generated `sources.lock.json`. Taking the upstream
version and regenerating the source lock resolved both. This release added
no migrations, and setup reported the restored database was current.
