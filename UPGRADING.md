# Upgrade an adapted Purse installation

Purse release tags, such as `v0.2.1`, identify seed source. Keep the tag you
started from in your business repository's history and keep local work on
a business branch. Keep reusable business instructions and configuration in
their own directory. Workspace settings such as intake forms, role grants and
approval policies live in the installation database and travel in the ordinary
archive. An update to source does not reapply your example files.

## Rehearse before changing the working installation

1. Commit your business's source changes and record its exact commit with
   `git rev-parse HEAD`. Retain that source and its applied migrations with the
   private backups described in [Backup and restore](docs/backup-and-restore.md).
   Include private settings and a stopped snapshot of `.wrangler/state` if you
   need to recover the same installation, including its accounts and sessions.
2. Make a separate checkout of your **adapted commit**, set it up with its own
   owner and a free loopback port, and restore the old archive there. Follow the
   backup guide for the erasure journal and optional encrypted supplement. This
   gives the upgrade a copy of your data and an independent runtime.
3. Bring in the target release. In a business repo with the Purse source remote
   named `purse-upstream`, use the following commands.

   ```sh
   git fetch purse-upstream tag v0.2.1
   git merge --no-ff --no-commit v0.2.1
   git status --short
   ```

   Add that remote once with
   `git remote add purse-upstream https://github.com/just-every/run-purse.git`
   if needed. For a direct clone, use its existing seed remote. Choose the
   specific release tag you intend to incorporate.
4. Review the merge before committing.

   | Change | How to carry it forward |
   | --- | --- |
   | Business files in their own directory | Keep them as business source. They merge independently unless both branches edit the same path. |
   | Seed files edited by both sides | Read both versions with `git show :2:path` and `git show :3:path`. Reapply the intent of your business edit over the new release and rerun its feature checks. |
   | Dependency pins and lockfile | Take the release's pins and frozen lock as a pair, then reapply any business dependencies and regenerate the lock with the release's package manager. Read the exact CLI pin in `package.json`. |
   | Applied migrations | Preserve existing filenames and bytes. If an unapplied business migration collides with a release migration, give the business migration a new unused name after the release's additions. If both names already have different applied histories, reconcile them explicitly before running setup. |
   | Generated metadata | Keep upstream release history. Regenerate contract projections if you edited `CONTRACT.md`, using the commands in `AGENTS.md`. Stage the resolved source, regenerate `sources.lock.json` with `node scripts/edition-authoring/cli.mjs lock`, and run the source checks. |
   | Local setup branding | Setup in this release writes `src/branding.json`. A business that tracks its own defaults can resolve that file deliberately. Otherwise keep the business values separately and restore the tracked defaults once the setup-driven local check is complete. |

   Stop and investigate unexpected data or migration differences before
   committing the merge. While the merge is in progress, `git merge --abort`
   returns a clean starting worktree to its previous commit.
5. Stop the rehearsal's runtime, run `rer install` and `rer setup` in that same
   checkout, then start it again and check your forms, policies, originals and
   a narrower member's access. Setup uses the merged source and preserves the
   saved owner, origin, settings and data. Stop the runtime, export again and
   restore that export into an empty checkout of the merged commit. Run
   `rer verify` and `rer run sources:check` on the merged source.

Once the rehearsal passes, apply the reviewed merge to the working business
checkout and repeat installation, setup and the checks there. Keep the original
source and backup until the upgraded export has restored successfully.

Restore an older archive with the source that made it, then upgrade that
installation in place. Checking out an older Git commit leaves any
new migrations applied to the database. Recover into separate resources from
the pre-upgrade backup if you need to return to the earlier version.
