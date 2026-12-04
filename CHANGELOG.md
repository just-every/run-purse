# Changelog

## 0.2.5 (4 Dec 2026)

- Pin rer 0.2.191 and refresh the Base agent door. Signed Business agents discover the existing Purse MCP tools through the declared surface.
- Use Purse's configured sender for the deployment-signed owner-mail check in `rer smoke`. A linked Auth owner claim records verified ownership for the managed relay.
- Set up a named purchasing workspace with company coding and private category drafts from `rer setup --answers`. An intake administrator confirms publication in Settings.
- Follow the shared Base agent instructions for company setup, adaptation and upgrades.

Migration `0053_dependency_key_custody.sql` adds sealed dependency-key custody metadata.

## 0.2.4 (2 Dec 2026)

- rer 0.2.177: setup finishes inside an agent sandbox that refuses ps. Notification, digest and saved-report email subjects, and the exception mark on approvals, use the installation name from src/branding.json (the signed-in top bar and title already do).

This release adds 0051_saved_report_schedules.sql and 0052_supplier_onboarding.sql since v0.2.2.

## 0.2.3 — 2026-12-02

Notification, digest and saved-report email subjects, and the exception mark on approvals, use the application name saved during setup (`src/branding.json`). There are no migrations.

## 0.2.2 — 2026-12-02

Purse 0.2.2 takes Run Edit Run relay mail from the deploy env file. It pins rer 0.2.140.

A sender from a Run Edit Run Business (`MAIL_PROVIDER=rer`, `MAIL_FROM`, `MAIL_RELAY_URL` and the private `MAIL_API_KEY`) goes into the private `--env-file` as it is and is bound to the Worker; before, `MAIL_RELAY_URL` was not bound, so sign-in mail failed after a deploy that looked healthy. Other providers are unchanged.

There are no migrations. A redeploy keeps the Worker's held key and sender. To move an existing Worker to the relay, run `rer deploy --env-file <file> --set-secret MAIL_PROVIDER,MAIL_FROM,MAIL_RELAY_URL,MAIL_API_KEY` once.

## 0.2.1 — 2026-11-30

Release carries the site bundle.

No database migrations are added in this release.

## 0.2.0

The first release since 0.1.1 (25 Oct 2026). It carries the work landed on main since then and makes the hosted demo start.

### Hosted demo

- The demo starts in seconds. Its twelve sample suppliers were each screened against the live Commerce screening list while the demo was being prepared: a 19 MB download and a full parse per supplier, well over a minute in all, so the start ran past its one-minute reservation and every visitor saw "The demo did not start". The sample suppliers are now screened against a one-entry sample list, named as sample data in each supplier's screening history. A supplier a visitor adds or screens again still reads the live list.
- Each published release redeploys the demo at its tag.

### Purchasing

- An agent door: paired agents work inside company money limits, with a named person's approval for anything over a cap.
- SAML sign-in.
- Cross-team reviews, conditional approval pools and parallel reviews.
- Supplier tax records with W-9 review, supplier shipment receipts and receipt corrections, deposits and deposit rules.
- Travel requests with mileage rates, internal comments with scoped search, reviewed budget dispositions, and a record of how a restore established its erasure history.
- A Business can run Purse with mail off, and Purse takes its name, brand and people from a connected Business.

### Upgrading

- Thirteen migrations, 0038 to 0050, apply in order on the next deploy. Keep the previous source and a private native export first (OPERATIONS.md).
- Built with rer 0.2.140.
