# Saltmarsh Outdoor Co.

Saltmarsh is a fictional online outdoor-gear retailer. A small warehouse in
Scarborough, Maine receives seasonal inventory and ships web orders. The
warehouse lead checks deliveries against packing slips. The example uses USD
and Eastern time.

## Start the installation

Use a fresh checkout or worktree for this example so its owner and warehouse
records stay separate from real purchasing data. Follow the
[local install steps](../../RUN-LOCALLY.md#install-for-a-real-owner), then
substitute these setup commands. The sample contains a fictitious owner.

```sh
rer install
mkdir -p .rer/local
install -m 600 examples/saltmarsh-outdoor/setup.answers.json .rer/local/saltmarsh.answers.json
rer setup --answers .rer/local/saltmarsh.answers.json --non-interactive
rer dev
```

Open the private signed-in link on this computer and confirm the owner in
**Finish setup**. The workspace uses the Saltmarsh name and evergreen accent.
The development title ends in **Dev**.
Its request box asks “What stock or supplies does the warehouse need?”

## Configure the warehouse

Use [workspace.json](workspace.json) for the exact settings. These are ordinary
Purse Settings records.

1. In **Settings → Business and authority**, save Saltmarsh Outdoor Co., USD,
   Scarborough warehouse, Warehouse cost centre, Stock replenishment project
   and `America/New_York` as the installation timezone.
2. In **Settings → People**, save Morgan Ellis as an active `receiver` at
   `receiver@dev.localhost`. In **Responsible receiver rules**, choose
   Scarborough warehouse and leave Purchase category blank so the rule applies
   to all inbound orders at that location. Select Morgan and save the reason
   from the example. Assigned receipts now go to the warehouse receiver. The
   location rule takes precedence over the usual requester assignment.
3. In **Settings → Category forms**, create **Warehouse stock replenishment**
   with purchase type **goods** and the defaults in the example. In **Header
   fields**, add `stock_season`, label it **Stock season**, choose **Purse list**,
   enter one option per line and mark it required and active. Check **Publish
   for requesters** and click **Publish category form**. Requests using this form require
   the choice before submission.

## Try the purchase

1. In **People**, give `requester@dev.localhost` the requester capability and
   `approver@dev.localhost` the approver capability. Add a test supplier in
   **Suppliers** and an approval policy for USD, Retail stock and Stock
   replenishment, with `approver@dev.localhost` as the independent approver.
   For this example, use a $5,000 authority limit and $25,000 budget.
2. As the requester, in **Requests → Guided purchase intake**, pick
   **Warehouse stock replenishment**. Ask for 24 snowshoe repair kits at $8.50
   each, set a need date and choose **Winter trail**. Save the draft and submit
   it. Its request card shows **Stock season · Winter trail** without opening
   the record. To change local personas, use the choices on `/signin` from
   a separate browser profile or use `rer dev --as PERSONA` to get a private
   sign-in link.
3. In **Search**, set **Header choice (exact value)** to `Winter trail`.
   It finds that request within your current read access and finds its PO
   once one exists.
4. As the approver, approve the request. As owner, open **Reports**, choose
   **header · Stock season** under **Group by**, apply the filter and save
   the current view. Download its CSV. The **Rows** records carry the choice
   in the `header:<form-id>:stock_season` column. The report includes requests
   backed by a reservation and POs or bills that contribute to spend. Use the
   saved report download for this field.
5. To try receiving, open **Settings → PO document profiles**. For Scarborough
   warehouse, choose `*` for all categories. Use Saltmarsh Outdoor Co. for
   the legal, bill-to and ship-to names, “Example warehouse, Scarborough,
   ME 04074” for the two addresses and “Warehouse purchasing” as the buyer
   contact. Set the purchase terms to “Include the PO number on the packing
   slip.” Raise and issue the approved request as a PO. The PO's **Responsible
   receiving** panel shows the assigned receiver. Sign in locally as the
   receiver to confirm the delivery.

Saving a supplier requires the local Worker to reach the public Commerce
screening list at `data.trade.gov`. If the Worker has no outbound access,
Purse refuses the save. For a disposable walkthrough with synthetic suppliers,
stop dev and run `RER_SERVER_JOURNEY=1 rer dev` to use Purse's browser-test
screening fixture. Use ordinary `rer dev` and live screening for real suppliers.

The focused test exercises the same settings through the native authenticated
API, including approval, issue, scoped search, CSV and receiving.

```sh
node --test --test-name-pattern='Saltmarsh stock season' tests/custom-fields.test.mjs
```
