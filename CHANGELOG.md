# Changelog

## 0.2.8 — 2026-12-31

Changing the catalogue item or location of a stockroom shelf clears the previous count, the time and the name of the person who counted it. The shelf shows “Not counted” until you count again. Renaming the shelf alone keeps all three.

A closed replenishment request can still name the previous goods. Before relying on a reused shelf, check the catalogue item and location, then recount. This update cannot correct counts carried over by earlier swaps.

There are no migrations.

## 0.2.7 — 2026-12-18

- Workspace navigation is grouped. On wide screens it is a side rail with icons: Requests, Orders and Overview first, then Sourcing (Suppliers, Catalogue, Agreements, Preparation), Insights (Search, Reports, Value) and Administration (Authority, Settings, Imports, Audit), each shown only to people who may open it, with the signed-in address at the foot. On narrower screens Requests, Orders and Overview stay in the bar and More opens the other groups; choosing a destination or Escape closes it.
- Requests puts Ask Purse and a new draft above the feed instead of at the foot, with Waiting on you beside the heading. The legal entity, team and channel filters sit under the composer, and on phones fold behind a Filters button that names the active filters. Older decided requests fold under Earlier, now below the live ones, and Draft from a description opens from its own fold.
- Orders lists purchase orders straight after the procure queue, with status filters that show their counts and a Purchase and supplier column: the request title, or the line descriptions for a split or combined order, with the supplier under it. On phones each order is a compact card. The invoice inbox and receipt rules follow the order list.
- The procure queue heading shows how many purchases wait for a PO and appears only when some do. Generated POs with no lines left fold into PO generation history, grouped by reason.

There are no migrations.

## 0.2.6 — 2026-12-12

Business can verify the active Purse owner after setup and retire one agent access token without interrupting other sessions. Native Preview and Demo Open links follow Purse’s owner sign-in destination with rer 0.2.245.

Apply migration 0057 to retain individual Business token denials. Existing purchasing data and settings stay in place.

Back up before upgrading. Installer grant issuance remains closed. Restore with the exporting version and an archive containing all active denials. A newer journal alone cannot restore missing denials. Keep Business bearer access closed through the last missing expiry, including during rollback.

## 0.2.5

The first owner can edit a supplier-visit estimate in Requests. Explicit company answers prepare private intake categories. Purse uses rer 0.2.199. Migrations 0053–0056 add installation-local mailbox proof, installer grant storage and the first-content decision.

Includes main’s approval-time line supplier corrections and supplier-group budget allocation checks.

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
