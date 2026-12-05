// The company fixture uses the same first-run handler and native owner transport as the built Worker.
import { withFirstRun } from '@runeditrun/rer/modules/first-run';
import { authResponse, type Bindings } from '../src/auth.server';
import { firstContentPlan } from '../src/purse/first-content-occupancy';
import { openFirstContent } from '../src/purse/first-run';
import { api } from '../src/purse/api';

const company = {
    name: 'Cedar Quay Studio', timeZone: 'America/Halifax', currency: 'CAD',
    locations: ['Halifax workshop'], costCentres: ['Fabrication'], projects: ['Studio operations'],
    purchaseCategories: [{ name: 'Lighting components', purchaseType: 'goods' }],
};
const worker = {
    async fetch(request: Request, env: Bindings, ctx: ExecutionContext) {
        const headers = new Headers(request.headers);
        headers.set('host', new URL(request.url).host);
        request = new Request(request, { headers });
        const response = await authResponse(request, env);
        if (response) return response;
        if (new URL(request.url).pathname === '/app') {
            await openFirstContent(request, env, company);
            return new Response(null, { status: 204 });
        }
        return api.fetch(request, env, ctx);
    },
};
const ready = withFirstRun<Bindings, typeof worker>(worker, firstContentPlan(company));
const invalid = withFirstRun<Bindings, typeof worker>(worker, firstContentPlan({ ...company, currency: 'JPY' }));
// Record only statement text prepared by this real D1 handler. Bound data stays in D1.
const statements = new Set<string>();
export default { fetch(request: Request, env: Bindings, ctx: ExecutionContext) {
    const path = new URL(request.url).pathname;
    if (path === '/fixture/statements') return Response.json([...statements]);
    const DB = new Proxy(env.DB, { get(target, key) {
        if (key === 'prepare') return (sql: string) => { statements.add(sql); return target.prepare(sql); };
        const value = Reflect.get(target, key, target);
        return typeof value === 'function' ? value.bind(target) : value;
    } });
    return (path === '/fixture/invalid-health' ? invalid : ready).fetch(request, { ...env, DB }, ctx);
} };
