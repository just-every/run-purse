# Harbour & Vine

Harbour & Vine is a fictional independent wine bar and bottle shop. Its 18 staff
work across Fitzroy and South Melbourne. The two venues share a beverage buyer
and finance lead. Shift leads order by venue and managers review cellar purchases.
The installation uses AUD and `Australia/Melbourne`.

## Install the brand

From the repository root in a disposable checkout, follow
[checkout setup](../../RUN-LOCALLY.md#install-from-a-checkout) through
`rer install`. Use the example answers for setup:

```sh
mkdir -p .seed
install -m 600 examples/harbour-and-vine/branding.json .seed/harbour-and-vine.answers.json
rer setup --owner-email owner@example.test --non-interactive --answers .seed/harbour-and-vine.answers.json
rer dev
```

In a [Linux container without a child-reaping init](../../RUN-LOCALLY.md#linux-containers-with-a-non-reaping-pid-1),
prefix the setup command with `python3 scripts/run-with-child-reaper.py`.
Open the private owner link on the machine running Purse and complete
`/setup`. The lobby, sign-in and workspace show **Harbour & Vine**. The
installation accent is shiraz `#732448`. After you save the business settings
below, the Requests shortcut and composer say **Request stock or venue supplies**.

## Configure purchasing as owner

Use [purchasing.json](purchasing.json) as the source for these Settings values.

1. Under **Business and authority**, save Harbour & Vine in AUD, with Fitzroy
   and South Melbourne on separate location lines. Set cost centres to
   `Beverage, Venue operations`, projects to `Core range, Events` and the
   time zone to `Australia/Melbourne`.
2. Under **People**, save active member Jo Nguyen as requester, Maya Tran as
   approver, and Elliot Brown as approver and buyer. The file lists the email
   addresses for the local personas. Open each persona using
   `rer dev --as requester`, `rer dev --as approver` or `rer dev --as buyer`.
   Use separate browser profiles when switching between the owner and staff.
3. Under **Category forms**, create **Cellar restock**, purchase type **Goods**.
   Set the default category to **Cellar stock**, currency to **AUD**, location
   to **Fitzroy**, cost centre to **Beverage** and project to **Core range**.
   Select **Publish for requesters** and click **Publish category form**.
   A South Melbourne requester selects their venue on the same form.
4. Under **Approval policies**, save **Cellar stock budget** for AUD, category
   **Cellar stock**, project **Core range** and department **Beverage**. Set
   Maya as primary approver, authority limit to `2500.00` and budget to
   `6000.00`. Enter Elliot's address in **Additional approvers** and
   `750.00` in **Additional approval threshold**. Finance reviews orders at
   AUD 750.00 and above after the manager approves.
5. In **Suppliers**, save **Yarra Ridge Wine Distribution** as **preferred**
   with the reason in `purchasing.json`. The running app retrieves a public
   screening list and requires a cleared result before the supplier can be
   selected. The automated local test uses the repository's synthetic list
   so it can run without that network request.

## Walk through the change

- As Jo, choose **Requests → Start a category request → Cellar restock**.
  Enter a request title, the supplier, a need date, terms, quantity and price.
  **Coding and cost split** shows **Cellar stock**. Create the draft and check
  the category on the request card. Use **Search → Coding or project → Cellar stock**
  with record type **Requests** to find it again.
- Submit a Fitzroy restock totalling AUD 749.99 and a South Melbourne restock
  totalling AUD 750.00. Maya approves each exact revision. The first becomes
  approved. The second stays pending until Elliot approves it.
- As owner, open **Reports → Spend and commitments**. Filter and group by
  **Category**, choose **Cellar stock**, and leave the date range open or
  include both need dates. Apply the filter, save the current view, and
  download CSV. The reserved rows include a `category` column with the same
  value and currency `AUD`.

The native HTTP test uses the settings file, a disposable D1 database and
separate operator sessions. It checks the category across create, list, search
and CSV, and checks both sides of the approval threshold:

```sh
node --test examples/harbour-and-vine/journey.test.mjs
```
