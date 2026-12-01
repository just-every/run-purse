export async function splitDepartmentApprovalsFixture(h, { enabled = true } = {}) {
    await h.command('business', {
        name: 'Austin office', currencies: ['USD'], locations: ['Austin'],
        costCentres: ['Marketing', 'Engineering'], projects: ['Office']
    });
    const requester = await h.member('desk-requester@example.test', ['requester']);
    const email = { Marketing: 'carla@example.test', Engineering: 'sam@example.test' };
    const marketing = await h.member(email.Marketing, ['approver']);
    const engineering = await h.member(email.Engineering, ['approver']);
    const supplier = await h.command('supplier', { name: 'Austin Office Furniture', status: 'preferred', reason: 'Reviewed supplier' });
    const budget = {
        currency: 'USD', category: 'Equipment', project: 'Office', limitMinor: 164800,
        budgetPeriod: { from: '2026-10-01', through: '2026-12-31' }
    };
    const policies = {};
    for (const [costCentre, budgetMinor] of [['Marketing', 800000], ['Engineering', 4000000]]) {
        policies[costCentre] = await h.command('policy', {
            ...budget, name: costCentre + ' Q4 equipment', costCentre, approver: email[costCentre], budgetMinor,
            splitDepartmentApprovals: costCentre === 'Marketing' && enabled
        });
    }
    await h.command('policy', {
        name: 'Legacy whole-purchase fallback', currency: 'USD', category: 'Equipment', project: 'Office',
        approver: email.Marketing, limitMinor: 500000, budgetMinor: 5000000
    });
    const input = {
        title: 'Austin standing desks', supplier: supplier.id, currency: 'USD', needDate: '2026-12-09',
        location: 'Austin', costCentre: 'Marketing', terms: 'Net 30',
        lines: [{
            description: 'Standing desk', quantity: '8', unitAmount: '412.00', category: 'Equipment', project: 'Office',
            allocations: Object.keys(policies).map(costCentre => ({ costCentre, project: 'Office', basisPoints: 5000 }))
        }]
    };
    return { requester, marketing, engineering, email, policies, input };
}
