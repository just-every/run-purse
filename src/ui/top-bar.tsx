import { useRef, useState } from 'react';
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
const primary = ['Requests', 'Orders', 'Overview'];
const sections = [
    ['Sourcing', 'Suppliers', 'Catalogue', 'Agreements', 'Preparation'],
    ['Insights', 'Search', 'Reports', 'Value'],
    ['Administration', 'Authority', 'Settings', 'Imports', 'Audit'],
];
const icons: Record<string, string> = {
    Requests: 'M3 4h18v13H9l-6 4z M8 9h8 M8 13h5',
    Orders: 'M5 3h14v18l-4-2-3 2-3-2-4 2z M9 8h6 M9 12h6',
    Overview: 'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',
    Suppliers: 'M4 10v11h16V10 M2 10l3-7h14l3 7H2 M9 21v-7h6v7',
    Catalogue: 'M3 4h6l3 2 3-2h6v15h-6l-3 2-3-2H3z M12 6v15',
    Agreements: 'M5 3h10l4 4v14H5z M9 9h5 M9 15l2 2 4-4',
    Preparation: 'M4 20l1-5L17 3l4 4L9 19z M14 6l4 4',
    Search: 'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0 M15 15l6 6',
    Reports: 'M4 4v16h17 M9 15v-4 M14 15V5 M19 15V8',
    Value: 'M3 18l7-7 4 4 7-9 M14 6h7v7',
    Authority: 'M12 2l8 3v6q0 7-8 11-8-4-8-11V5z M8 11l3 3 5-5',
    Settings: 'M3 7h4m4 0h10M3 17h10m4 0h4 M11 7a2 2 0 1 1-4 0 2 2 0 1 1 4 0 M17 17a2 2 0 1 1-4 0 2 2 0 1 1 4 0',
    Imports: 'M12 3v12m-5-5 5 5 5-5 M4 15v6h16v-6',
    Audit: 'M3 11a9 9 0 1 1 2 7 M3 5v6h6 M12 7v6l4 2',
};

export function TopBar({ actor, business, tab, onTab, onAsk, search = true }: { actor?: D; business?: string; tab?: string; onTab?: (tab: string) => void; onAsk?: () => void; search?: boolean }) {
    const tabs = actor ? workspaceTabs(actor).filter(t => t !== 'Suppliers' || actor.mayReviewSupplier || actor.permissions.some((permission: string) => ['procurement.manage','invoice.read'].includes(permission))) : [];
    const go = (t: string) => { if (t === 'Search') window.location.assign('/app?search=1'); else if (onTab) { onTab(t); window.scrollTo(0, 0); } else window.location.assign('/app?tab=' + encodeURIComponent(t)); };
    const [expanded, setExpanded] = useState(false);
    const toggle = useRef<HTMLButtonElement>(null);
    function collapse() {
        if (toggle.current?.offsetWidth) toggle.current.focus();
        setExpanded(false);
    }
    const destination = (name: string) => <button key={name} type="button"
        aria-current={tab === name ? 'page' : undefined}
        onClick={() => { if (expanded) collapse(); go(name); }}>
        <svg aria-hidden="true" viewBox="0 0 24 24"><path d={icons[name]}/></svg>{name}
    </button>;
    return <header className="top-bar">
        <div className="top-row">
            <a className="top-brand" href="/app"><img className="top-mark" src="/brand/mark.svg" alt="" width="40" height="39"/><span className="top-name" data-rer-name>{branding.name}</span></a>
            {business && business !== branding.name && <span className="top-business">{business}</span>}
            {search && actor && <form className="top-search" role="search" onSubmit={e => { e.preventDefault(); const q = String(new FormData(e.currentTarget).get('q') ?? '').trim(); window.location.assign('/app?search=1' + (q ? '&q=' + encodeURIComponent(q) : '')); }}>
                <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.5"/><path d="m15.5 15.5 5 5"/></svg>
                <input name="q" type="search" aria-label="Search purchasing records" placeholder="Search requests, orders, suppliers…"/>
            </form>}
            {onAsk && actor?.permissions.includes('request.create') && <button type="button" className="top-ask" onClick={() => { setExpanded(false); onAsk(); }}><img src="/brand/mark-32.svg" alt="" width="26" height="26"/>{branding.requestPrompt || `Ask ${branding.name}`}</button>}
        </div>
        {actor && <div className="top-row top-row-nav">
            <nav className="app-tabs" aria-label="Workspace" onKeyDown={event => {
                if (event.key === 'Escape' && expanded) collapse();
            }}>
                {primary.filter(name => tabs.includes(name)).map(destination)}
                <button type="button" className="nav-toggle" ref={toggle} aria-expanded={expanded}
                    aria-controls="workspace-links" onClick={() => setExpanded(!expanded)}>
                    {tab && !expanded && !primary.includes(tab) ? tab : 'More'}
                </button>
                <div id="workspace-links">
                    {sections.map(([label, ...names]) => {
                        const visible = names.filter(name => tabs.includes(name));
                        return visible.length > 0 && <div key={label} role="group" aria-label={label}>
                            <span>{label}</span>{visible.map(destination)}
                        </div>;
                    })}
                </div>
            </nav>
            <span className="top-who" title={actor.roles.join(', ')}>{actor.email}</span>
        </div>}
    </header>;
}
