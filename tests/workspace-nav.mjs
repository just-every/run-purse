// Workspace navigation keeps Requests, Orders and Overview in the bar. Below 1101px the other
// destinations sit behind More, so open it the way a person does before choosing or counting them.
const primary = new Set(['Requests', 'Orders', 'Overview']);

export async function workspaceNav(page) {
    const nav = page.getByRole('navigation', { name: 'Workspace', exact: true });
    await nav.waitFor();
    const more = nav.locator('button[aria-controls="workspace-links"]');
    if (await more.isVisible() && await more.getAttribute('aria-expanded') !== 'true') await more.click();
    return nav;
}

export async function openTab(page, name) {
    const nav = primary.has(name) ? page.getByRole('navigation', { name: 'Workspace', exact: true }) : await workspaceNav(page);
    await nav.getByRole('button', { name, exact: true }).click();
}
