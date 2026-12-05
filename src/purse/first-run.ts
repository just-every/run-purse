import type { Bindings } from '../auth.server';
import { operatorAuth } from '../auth.server';
import { companyContent, configureCompany } from './company-first-content';
import branding from '../branding';
import { eligible, emptyInstallation, guards } from './first-content-occupancy';
import { businessSettings } from './admin';
import { initializeSupplierMatching } from './supplier-identity';
import { actor, load, save } from './store';
import { travelCommands } from './travel';
import { Fault, put, type Actor, type State } from './types';

function starter(state: State, owner: Actor, displayName: string) {
    put(state, 'business', 'main', businessSettings({ name: branding.name, timezone: 'UTC', currencies: ['USD'],
        locations: ['Main'], costCentres: ['General'], projects: ['General'] }));
    // Travel is the native purchase type that can be drafted before choosing a supplier.
    const day = new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10);
    travelCommands(state, owner, 'travel-request', {
        title: 'Plan a supplier visit', currency: 'USD', location: 'Main', costCentre: 'General', project: 'General',
        travel: { traveler: displayName, travelerEmail: owner.email, purpose: 'Estimate a day trip to visit a supplier. Update the route, date and fare before submitting.',
            origin: 'Office', destinations: [{ city: 'Supplier site', country: 'US' }], departureDate: day, returnDate: day,
            costs: { groundTransportMinor: 2500, mealsIncidentalsMinor: 0 } },
    }, 'installer');
}

export async function openFirstContent(request: Request, env: Bindings, content = companyContent) {
    if (env.RER_DEMO === '1' || request.method !== 'GET' || new URL(request.url).pathname !== '/app') return;
    const pending = () => env.DB.prepare('SELECT 1 FROM p_first_content WHERE id=1 AND pending=1').first();
    if (!await pending()) return;
    const session = await operatorAuth(env).getSession(request);
    if (session?.operator.role !== 'owner') return;
    const owner = await actor(request, env);
    const conditions = await emptyInstallation(env.DB, owner.id);
    if (!await eligible(env.DB, conditions)) {
        await env.DB.batch(guards(env.DB, conditions, sql => `UPDATE p_first_content SET pending=0 WHERE pending=1 AND (${sql}) IS NOT TRUE`));
        return;
    }
    const { state, revision } = await load(env.DB), next = new Map(state);
    if (content) configureCompany(next, content);
    else starter(next, owner, session.operator.displayName);
    initializeSupplierMatching(next);
    try {
        await save(env.DB, owner, state, next, revision, {
            preconditions: guards(env.DB, conditions, sql => `INSERT INTO p_guard SELECT 0 WHERE (${sql}) IS NOT TRUE`),
            statements: [env.DB.prepare('UPDATE p_first_content SET pending=0 WHERE id=1')],
        });
    } catch (error) {
        if (!(error instanceof Fault && error.status === 409 && !await pending())) throw error;
    }
}
