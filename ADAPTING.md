# Adapt Purse for one business

Start with [a running checkout](RUN-LOCALLY.md#install-from-a-checkout).
[Harbour & Vine](examples/harbour-and-vine/README.md) walks through a two-site
business using the same controls and includes a runnable native purchasing test.

| Change | Where to make it |
| --- | --- |
| Installation name, brand colour and request wording | `rer setup` application answers. See [branding](ONBOARDING.md#installation-branding). |
| Business name, currencies, locations, cost centres, projects and time zone | **Settings → Business and authority**. Enter the installation's IANA time zone. |
| Who can request, approve, buy or receive | **Settings → People** plus native sign-in. In a disposable local checkout, `rer dev --as requester`, `--as approver`, `--as buyer` and `--as receiver` use the matching `@dev.localhost` addresses. Save their purchasing roles as owner first. |
| Default coding or a required purchase question | **Settings → Category forms**. Publish a form after saving business codes. **Requests → Purchase by category** applies its defaults. |
| Who approves and when a second person is needed | **Settings → Approval policies**. Set a primary approver, matching coding and a limit/budget. Put the second approver in **Additional approvers** and set **Additional approval threshold** in the policy currency. The threshold is inclusive and uses the request total. |
| Supplier-facing terms and addresses | **Settings → PO document profiles** before issuing POs. Set the buyer identity and shipping details for each location. |

A line's **Category** is a text code. Set its default on a category form and
use the same spelling in any matching policy. The form's **Purchase type** is
a separate built-in choice such as Goods or Services. Use a category when you
need a code to flow through all four surfaces:

1. **Requests → Purchase by category** pre-fills it in **Coding and cost split**.
2. The request card shows it while the request is active. **Open request** shows
   it on the lines after the request moves into earlier decisions.
3. **Search** accepts it in **Coding or project**. Select **Requests** to restrict results.
4. **Reports → Spend and commitments** can filter or group by **Category**.
   Apply the filters, then **Save current view → Download CSV** or **Download
   XLSX**. A draft appears in Requests and Search. Spend export rows begin with
   a reservation or another financial event. The accounting CSV is a separate
   invoice evidence handoff.

Use a **Header field** or **Line field** on the same form for information that
does not belong in coding. Saved spend reports surface these fields where a
retained purchase snapshot carries them. Purchasing Search's **Coding or project** filter
covers category, project, location and cost centre. It does not search arbitrary
custom-field answers.

For repeated trials, keep sample answers and configuration in an example
folder and use a disposable checkout. The native API uses the same validation
and access checks as the UI. [API.md](API.md) gives the commands, including
`business`, `intake-form`, `policy` and saved report endpoints. Run
`rer check --profile first-party` and your focused flow tests before
`rer verify`.
