The native owner configures the business and its purchasing grants in **Settings**. Set up the business codes before creating requests.

## Business codes

Under **Business and authority**, fill in:

| Field | What it holds | Example |
| --- | --- | --- |
| Business name | The name in the top bar and at the top of the Overview | Redbud Outdoor Co. |
| currencies (comma separated) | Every currency you buy in | USD |
| Locations (one per line) | Where things are delivered | Austin, TX on one line, Columbus, OH on another |
| costCentres (comma separated) | Who pays: the teams the request thread filters by | Operations, Marketing |
| projects (comma separated) | What it's for; each policy budget covers one or more | Operations, Marketing |

Choose **Save business**. Requests pick from these lists, so add a code here before anyone needs it.

## People and capabilities

Each person gets one or more purchasing capabilities:

| Capability | What it lets them do |
| --- | --- |
| requester | Draft requests, attach evidence and submit them for approval |
| approver | Approve, return or reject requests within their policies |
| buyer | Keep suppliers and the catalogue, generate and issue purchase orders, record invoices, download the accounting CSV |
| receiver | Record deliveries, rejections and returns against issued orders |

Under **People**, enter the person's name, email and initial capabilities,
then choose **Add member**. To restrict access before sign-in, add the person
as **Inactive** first. In **Access and buyer limits → Assign member roles**,
choose the person and select the existing grant under **Grant to replace**.
Choose the role, enable the restrictions you need and select their allowed
values. Save the role grant. To activate the person, return to **People** and
choose **Edit member profile**, then set **Active** and save. Profile changes
keep existing grant restrictions and buyer limits.

A requester normally sees their own purchases. Only select **Include department
purchases** if they should see peers' purchases in the restricted department.
Adding a narrow grant alongside a broad one leaves the broad grant effective.
Review the **Current member grants** table to confirm the result.

People need a native sign-in account and current purchasing grants:

- On your computer, use the exact persona address (for example,
  `requester@dev.localhost`) and run `rer dev --as requester` after configuring
  it. Open the private entry in a separate browser profile so the owner can
  stay signed in elsewhere. Local mail is suppressed. Never give someone
  access to the checkout or loopback dev entry to simulate a production seat.
- In a mail-enabled installation, invite the email you granted access to as a
  native `member` using the owner-authenticated `POST /auth/invite` endpoint.
  It expects same-origin JSON with `email`, `displayName` and `role: "member"`.
  The member follows the delivered link. A restored purchasing grant alone
  cannot sign the person in. Review those grants before re-inviting people.

In the member session, open **Requests** or **Orders** and verify a record in
scope. Try a record outside that scope through its direct link or search.
Verify that the member cannot change Settings or perform a write they lack
permission for. A native account with no effective purchasing grant receives a
purchasing access refusal. Native owners retain owner access.

## Approval policies

A policy says who may approve what. Under **Approval policies**, set:

- **Policy name** and **Approver email**.
- **Currency**, then the **Category** and **Project** it covers. `*` means all.
- **Authority limit**: the largest single request this approver may approve, entered as currency text, for example `10,000.00` for AUD 10,000.00.
- **Budget**: the total this policy may approve, entered as a currency amount.

Every line of a request must match the policy's category and project. Nobody can approve their own request. Two approvals made at the same moment can't spend past the budget.

To change a policy, choose **Edit policy** beside it.

## Delegation

When an approver is away, the owner can hand their authority to someone else for a while. Under **Delegation**, choose the policy, enter the **Delegate email**, when it **Expires** and the **Reason**, then **Delegate approval**. The delegation ends at its expiry. Decisions made under it say so in the request's **Decision history**.

Approvers can delegate their own policies and revoke them from the **Authority** tab.
