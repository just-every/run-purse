import assert from 'node:assert/strict';
import { harness } from './purse-harness.mjs';
import { nativeWebContext } from './native-web-fixture.mjs';
import { splitDepartmentApprovalsFixture } from './split-department-approvals-fixture.mjs';

export async function splitDepartmentApprovalsJourney({ browser, bundle, width }) {
    const h = await harness(), contexts = [];
    try {
        const { requester, marketing, engineering, email, policies, input } = await splitDepartmentApprovalsFixture(h, { enabled: false });
        const pageFor = async cookie => {
            const context = await nativeWebContext(browser, h, width, bundle, cookie);
            contexts.push(context);
            return context.newPage();
        };
        const owner = await pageFor(h.owner);
        await owner.goto(h.origin + '/app?tab=Settings');
        const policy = owner.getByRole('row').filter({ hasText: policies.Marketing.name });
        await policy.getByRole('button', { name: 'Edit policy' }).click();
        const separate = owner.getByRole('checkbox', { name: 'Separate approvals for split purchases' });
        assert.equal(await separate.isChecked(), false);
        await separate.check();
        await owner.getByRole('button', { name: 'Save policy', exact: true }).click();
        await policy.getByText('Separate department approvals', { exact: true }).waitFor();

        const employee = await pageFor(requester);
        await employee.goto(h.origin + '/app?tab=Requests');
        await employee.getByRole('textbox', { name: 'Ask Purse for something to buy' }).fill(input.title);
        await employee.getByRole('button', { name: 'New purchase request' }).click();
        const draft = employee.getByRole('region', { name: 'New purchase request' });
        await draft.getByLabel('Supplier', { exact: true }).selectOption(input.supplier);
        await draft.getByLabel('Need date', { exact: true }).fill(input.needDate);
        await draft.getByLabel('Location', { exact: true }).selectOption('Austin');
        await draft.getByLabel('Cost centre', { exact: true }).selectOption('Marketing');
        await draft.getByLabel('Description', { exact: true }).fill('Standing desk');
        await draft.getByLabel('Quantity', { exact: true }).fill('8');
        await draft.getByLabel('Unit price', { exact: true }).fill('412.00');
        await draft.getByLabel('Category', { exact: true }).fill('Equipment');
        await draft.getByLabel('Project', { exact: true }).selectOption('Office');
        await draft.getByLabel('Supplier-supplied terms').fill('Net 30');
        await draft.getByText('Item 1 coding and split', { exact: true }).click();
        for (const [index, department] of Object.keys(email).entries()) {
            await draft.getByRole('button', { name: 'Add split share' }).click();
            await draft.getByLabel('Split cost centre').nth(index).selectOption(department);
            await draft.getByLabel('Split project').nth(index).selectOption('Office');
            await draft.getByLabel('Share percent').nth(index).fill('50');
        }
        await draft.getByRole('button', { name: 'Save request draft' }).click();
        const requestCard = employee.getByRole('article', { name: input.title });
        await requestCard.getByRole('button', { name: 'Open request' }).click();
        const route = requestCard.getByRole('region', { name: 'Approval route' });
        for (const department of Object.keys(email)) {
            await route.getByRole('listitem').filter({ hasText: department }).getByText(department + ' · $1,648.00', { exact: true }).waitFor();
            await route.getByText(email[department], { exact: false }).waitFor();
        }
        await requestCard.getByRole('button', { name: 'Submit for approval', exact: true }).click();
        await route.getByText('Pending', { exact: false }).first().waitFor();
        const request = (await h.state(requester)).data.request.find(row => row.title === input.title);

        for (const [department, cookie, peer] of [['Marketing', marketing, 'Engineering'], ['Engineering', engineering, 'Marketing']]) {
            const approver = await pageFor(cookie);
            await approver.goto(h.origin + '/app?tab=Requests&request=' + request.id);
            const card = approver.locator('#request-' + request.id);
            const own = card.getByRole('button', { name: 'Approve ' + department + ' · $1,648.00', exact: true });
            await own.waitFor();
            assert.equal(await card.getByRole('button', { name: 'Approve ' + peer + ' · $1,648.00', exact: true }).count(), 0);
            await own.click();
            await card.getByRole('region', { name: 'Approval route' }).getByText('Decided by ' + email[department], { exact: false }).waitFor();
            assert.equal((await h.state(requester)).data.request.find(row => row.id === request.id).status, department === 'Marketing' ? 'pending' : 'approved');
        }
        console.log('Parallel department approvals browser journey passed at ' + width);
    } finally {
        for (const context of contexts) await context.close();
        await h.close();
    }
}
