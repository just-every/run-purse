import branding from '../branding';
import type { D } from './shared';
/** The workspace screens a person can open, in top-bar order; the Requests thread is home. */
export function workspaceTabs(actor: D) {
    const catalogueManager = actor.grants?.some((grant: D) => grant.permissions.includes('procurement.manage') && Object.keys(grant.scope).length === 0 && Object.keys(grant.roleScope ?? {}).length === 0);
    const has = (...permissions: string[]) => permissions.some(permission => actor.permissions.includes(permission));
    return [...(has('request.read','request.create','request.approve') ? ['Requests'] : []),
        ...(has('request.read','po.read','invoice.read') ? ['Overview'] : []),
        ...(has('po.read','invoice.read') || actor.mayApproveNonPo ? ['Orders'] : []), 'Search',
        ...(has('report.read','performance.read') ? ['Reports'] : []), ...(has('request.read') ? ['Value'] : []),
        ...(has('request.create','procurement.manage','invoice.read') || actor.mayReviewSupplier ? ['Suppliers'] : []),
        ...(has('procurement.manage') ? ['Catalogue'] : []), ...(has('procurement.manage','performance.read') || actor.mayReadAssignedAgreement ? ['Agreements'] : []),
        ...(has('request.create','procurement.manage','payable.approve') || actor.mayReviewRecurring ? ['Preparation'] : []),
        ...(has('request.approve') ? ['Authority'] : []),
        'Settings',
        ...(actor.roles.includes('owner') ? ['Imports'] : []), ...(has('audit.read') ? ['Audit'] : [])];
}
/** One white top bar: the mark and slab wordmark, the business, search, and Ask Purse; under a hairline,
 * the workspace tabs and who is signed in. Ask Purse and the thread's composer are one control. */
export function TopBar({ actor, business, tab, onTab, onAsk, search = true }: { actor?: D; business?: string; tab?: string; onTab?: (tab: string) => void; onAsk?: () => void; search?: boolean }) {
    const tabs = actor ? workspaceTabs(actor).filter(t => t !== 'Suppliers' || actor.mayReviewSupplier || actor.permissions.some((permission: string) => ['procurement.manage','invoice.read'].includes(permission))) : [];
    const go = (t: string) => { if (t === 'Search') window.location.assign('/app?search=1'); else if (onTab) onTab(t); else window.location.assign('/app?tab=' + encodeURIComponent(t)); };
    return <header className="top-bar">
        <div className="top-row">
            <a className="top-brand" href="/app"><img className="top-mark" src="/brand/mark.svg" alt="" width="40" height="39"/><span className="top-name" data-rer-name>{branding.name}</span></a>
            {business && business !== branding.name && <span className="top-business">{business}</span>}
            {search && actor && <form className="top-search" role="search" onSubmit={e => { e.preventDefault(); const q = String(new FormData(e.currentTarget).get('q') ?? '').trim(); window.location.assign('/app?search=1' + (q ? '&q=' + encodeURIComponent(q) : '')); }}>
                <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.5"/><path d="m15.5 15.5 5 5"/></svg>
                <input name="q" type="search" aria-label="Search purchasing records" placeholder="Search requests, orders, suppliers…"/>
            </form>}
            {onAsk && actor?.permissions.includes('request.create') && <button type="button" className="top-ask" onClick={onAsk}><img src="/brand/mark-32.svg" alt="" width="26" height="26"/>{branding.requestPrompt || `Ask ${branding.name}`}</button>}
        </div>
        {actor && <div className="top-row top-row-nav">
            <nav className="app-tabs" aria-label="Workspace">{tabs.map(t => <button key={t} type="button" aria-current={tab === t ? 'page' : undefined} onClick={() => go(t)}>{t}</button>)}</nav>
            <span className="top-who" title={actor.roles.join(', ')}>{actor.email}</span>
        </div>}
    </header>;
}
