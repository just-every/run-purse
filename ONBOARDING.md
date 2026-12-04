# Purse setup adapter

First-party setup runs through `rer setup`. The public
command's flags, effects, state handling and exits are defined in
`SEED-COMMAND-CONTRACT.md`; use `RUN-LOCALLY.md` for the owner workflow. The
onboarding package supplies the shared lifecycle used by the command adapter.
It is not a separate first-party setup command.

## Edition-owned inputs

The Purse edition owns:

- `rer-setup.json`, the single source of setup fields, groups, defaults,
  managed secrets and ordered setup steps;
- `scripts/installer/local.mjs`, the declarative adapter for actual build,
  migration, start, health, owner, sign-in, deployment and portability behavior;
- `scripts/installer/ui/seed.mjs` and its background artwork, which describe
  the product presentation for setup surfaces;
- `src/branding.json` and `src/first-run.json`, the tracked seed defaults.

## Company first run

Use a private answers file with `OWNER_EMAIL` and a `company` object.
The owner address grants the local first owner access. The company name,
currency and IANA time zone initialize **Settings → Business and authority**.
Company setup requires a currency with two minor-unit digits for Purse's
fixed two-decimal money arithmetic.
Set `company.email` to a mailbox the company wants to publish for supplier
and purchasing questions. It appears as **Contact purchasing** on the
signed-out lobby. Keep private addresses and credentials out of `company`.
RER writes company content and shared branding details to tracked source.

For company-specific coding, provide `locations`, `costCentres` and
`projects` as lists of names. They default to Main, General and General.
`purchaseCategories` takes up to 50 objects with a `name` and `purchaseType`
of `goods`, `services`, `software`, `contractors` or `equipment`. Goods and
Services are the default drafts. Each draft prefills the requested category and
currency. Coding with a single choice is prefilled. For dimensions with several
choices, staff choose the applicable code.

First run saves the profile and inactive category drafts together and records
a **Purse setup** event in Audit. An authorized operator reviews a draft in
**Settings → Category forms**, selects **Active** and **Publish for requesters**,
and submits **Publish category form**. That confirmation records the operator's
publication consent and makes the form available to requesters. Setup can run
again without replacing purchasing records. The owner uses Settings to grant
staff capabilities and configure approval rules, and uses Suppliers or Imports to review known
suppliers. Supplier offers and invitations continue to use Purse's existing
link-based flows.

## Linked Auth and the verified owner

Use `IDENTITY_PROVIDER` to link an approved Auth installation through the
`oidc-provider@1` dependency. Keep the generated `INSTALLATION_KEY` in the
installation's private settings. An Auth link uses the `auth` provider ID.
Use a separate ID for any additional static OIDC provider.

On a fresh installation, an Auth approval that carries a verified owner grant
records that grant with the native owner and session. The linked Auth button on
`/signin` also accepts that grant during the first sign-in. A signed native
owner claim opens the owner's session with native authority. The managed relay
requires the provider-verified mailbox recorded by linked Auth.

## Installation branding

Set `APP_NAME`, `PRIMARY_COLOR` (a six-digit hex colour) and optional
`REQUEST_PROMPT` with `rer setup --answers PATH` using a private JSON file.
Use an empty string to reset the request wording to its default.
See the [example answers](examples/harbour-and-vine/branding.json).
The setup adapter saves just these public presentation values to the
gitignored `.purse-branding.json` before the build. Vite uses them in dev and
build output. An installation without those saved values uses the defaults
in `src/branding.json`. The old tracked branding file remains a supported
source of defaults for existing forks. Reset retains this branding in the
checkout. An installation backup preserves purchasing data and excludes
checkout branding. Keep the branding answers separately and supply them on
setup in the destination checkout.

The name appears in the lobby, sign-in and workspace and in supplier
web forms. The request wording applies to the Requests shortcut and composer.
The setup colours theme the installed app. The separate Purse run site uses
the seed's product identity.

The owner email is required. The local CLI may prompt for it or accept
`--owner-email` for a disposable address. Managed secrets are kept private.
The owner-claim step uses the declared owner and setup-token fields.
Keep setup defaults factual and do not infer owner identity or credentials.

When fields change, update `setup.sha256` in `rer-project.json` to the
digest of `rer-setup.json` (run `sha256sum rer-setup.json` on Linux or
`shasum -a 256 rer-setup.json` on macOS). Then run `rer check --profile
first-party` and refresh the edition source lock.

The adapter exports `install` and `commandAdapter`. The command adapter points
to the same root manifest and declares the real internal targets: build,
migrations, Vite development, production preview, verification, owner-account
deployment and local portability. Keep internal targets distinct from public
RER aliases to avoid recursive calls.

## Lifecycle and safety

RER validates answers before effects. Setup preserves an existing owner, data
and exact private settings on reruns; it does not create a second owner or
rotate secrets. It performs the real build and local migrations, prepares the
first owner through operator-auth, requests an ordinary sign-in message and
checks the development outbox. The temporary Worker stops before setup exits.
Sign-in uses the configured loopback origin and local outbox; no external mail
is sent.

The shared adapter lifecycle captures declared child commands, redacts
credential values from output and private logs, stops owned descendants on
failure or cancellation, and restores private settings after build. Adapter
hooks must use the shared command store for child work, report the actual
health endpoint, and preserve process cleanup. Never pass secrets as command
arguments, print generated values, or add sample providers or mock runtime
fallbacks.

Canonical local durable data is `.wrangler/state`; private settings and
installer records remain outside source control. State selection rejects
symlinks, unsafe overlap and ambiguous prior state. Preserve unclear bytes and
require explicit recovery. Local export/import uses the declared portability
policy, verifies archives and restores atomically into an empty destination.
Every first-party seed verifies a complete local export/import/export round
trip across supported resources. Remote transfer requires complete resource
coverage; unsupported targets fail visibly.

Preserve applied migration history. Make schema changes with forward
migrations and verify transition and recovery for existing data. The edition
owns its real resource names, migration choices, auth behavior, data policy
and deployment inputs. Keep authorization in every private server handler and
keep server-only secrets out of client bundles.

For command flags, reset inventory, transfer exclusions, account credentials,
managed foreground server lifecycle, and verification boundaries, follow
`RUN-LOCALLY.md` and `SEED-COMMAND-CONTRACT.md`. Local checks do not prove
provider delivery or hosted acceptance.
