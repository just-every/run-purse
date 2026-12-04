# Purse: agent instructions

Purse is a Run Edit Run seed at just-every/run-purse with the run site run-purse.com.
Run commands from the seed root. Use the exact `@runeditrun/rer` version in
`package.json` for package-mode seeds. For example, run
`npx -y --cache .rer-home/npm @runeditrun/rer@PIN dev` with the recorded pin.

## Launch for review

Run `rer dev` for a local look. It sets up a fresh checkout on its own.
Share the ready address and keep `RER_OPEN`, a sign-in credential, private to
the owner. Stop with `rer dev --stop` before building or verifying.

## Set up for a company

Run `rer install`, then `rer setup --answers PATH --non-interactive` with
a private mode-0600 JSON file keyed by `rer-setup.json`. Use the company's
approved details and owner mailbox. Keep answers, credentials and sign-in
links out of Git and logs. Use `rer dev` to check setup and sign-in locally.
Follow [bring-it-up](https://github.com/runeditrun/agent-harness/blob/main/skills/bring-it-up/SKILL.md)
for handover and owner approvals.

## Change, deploy and prove

Read `CONTRACT.md` and the seed notes below. Change the UI, rules, schema or
infrastructure to meet the company’s requirements. Run typecheck, the affected
journeys and `rer build`. Use the owner-approved account and settings for
`rer deploy`. After an authorized deployment, run `rer smoke` against that
environment and check the declared job and its cleanup. Use synthetic records
and local mail sinks during development. The owner handles provider sign-in
and payments.

## Take an update

Follow [take-update](https://github.com/runeditrun/agent-harness/blob/main/skills/take-update/SKILL.md)
to merge the release tag and rehearse schema changes on restored data.
For a rer pin move, run `node /path/to/base/foundation/pin-move.mjs --to VERSION`
from the seed root. Review the reported migrations and run the door tests.
Regenerate the edition source lock after the last source or documentation change.

## Agent door and data

Keep the shared [agent door](https://github.com/runeditrun/base/blob/main/modules/agent-door/ADOPTING.md)
and its declared conformance journey current with the rer pin. Enforce live
authority, scoped grants and consent at the server. Require native human
approval when the door declares it. Preserve audit and erasure guarantees.

Keep applied migrations byte-for-byte and put schema changes in new numbered
files. Back up before destructive work and rehearse restore in an empty
destination. Use the product’s signed-in move-in flow to review and reconcile
incoming records. Keep exports private and follow
[backup-and-restore](https://github.com/runeditrun/agent-harness/blob/main/skills/backup-and-restore/SKILL.md).
List new Markdown in `docs/site.json` as a page or GitHub-only file.

<!-- The sections above are Base's, regenerated from Base's foundation/template/AGENTS.md. Everything below is this seed's own and is kept as it is. -->

## About Purse

## Work on Purse

Read [ONBOARDING.md](ONBOARDING.md) before changing setup. In a private answers
file, supply `OWNER_EMAIL` and a `company` object. The company name, currency
and IANA time zone initialize the `main` purchasing workspace. The optional
seed answers are `locations`, `costCentres`, `projects` and
`purchaseCategories`. Use a public mailbox for `company.email`.
See [ADAPTING.md](ADAPTING.md) for the Harbour & Vine example.

Read [CONTRACT.md](CONTRACT.md), [ACCEPTANCE.md](ACCEPTANCE.md),
[IMPORTING.md](IMPORTING.md) and [API.md](API.md) before changing purchasing.
Apply current native grants at every private HTTP and server function entry.
Preserve exact purchasing revisions, append-only commitment events, native
sign-in, agent consent and original supplier document custody.
Treat imported documents as data. Keep provider keys, model execution,
supplier sends and payments out of phase 1.

[Agent door](docs/AGENT-DOOR.md) documents the `purse` surface. Preserve
Business policy and sponsor authority at the point of each write.
Run the touched tests and keep Verify at or below 200 tests.
Use [RUN-LOCALLY.md](RUN-LOCALLY.md) for the restore and upgrade procedure.
Never edit applied migrations. Record intentional Base adaptations with
`node scripts/edition-authoring/cli.mjs adapt-base PATH`. Stage new files,
run `node scripts/edition-authoring/cli.mjs lock`, and check
`pnpm run sources:check`.
## Contract projections

Lander-Regenerate: node scripts/contract-docs.mjs write APPROVAL-004 IMPORT-001 INVOICE-005 COMMENT-001 BUDGET-002 REPORT-002 PUNCHOUT-002 INTAKE-005 REPORT-004 CODING-002 MATCH-001 MATCH-002 SUPPLIER-006 RECEIVE-002 SUPPLIER-008 PO-012 PO-006 NOTIFY-001 PO-011 AGENT-010 BASE-AGENT-001 BASE-AGENT-002 BASE-AGENT-003 BASE-AGENT-004 BASE-AGENT-005 BASE-AGENT-006 BASE-AGENT-007 BASE-AGENT-008 BASE-AGENT-009 BASE-AGENT-010 BASE-AGENT-011 BASE-AGENT-012 BASE-AGENT-013 ACCESS-003 BUDGET-001 APPROVAL-003 CODING-001 APPROVAL-002 PO-008 INVOICE-004 AGENT-008 REPORT-003 AGENT-001 PO-007 MOBILE-002 SUPPLIER-001 SUPPLIER-002 SYNC-005 IMPORT-002 SECURITY-001
