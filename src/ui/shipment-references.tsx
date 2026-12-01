import { calendarDay, Details, when, type D } from './shared';

export function ShipmentReferences({ entries, lines }: { entries: D[]; lines: D[] }) {
    const packageKey = (entry: D) => `${entry.carrier}:${entry.trackingNumber.toUpperCase()}`;
    const reportedPackages = new Set(entries.filter(entry => entry.advanceNotice && !entry.erasure).map(packageKey));
    const active = entries.filter(entry => !entries.some(next => next.correctionOf === entry.id)
        && (entry.advanceNotice || entry.erasure || !reportedPackages.has(packageKey(entry))));
    const reference = (entry: D) => <>{entry.advanceNotice && <>Advance shipment notice · </>}{entry.erasure ? 'Shipment reference withdrawn by personal-data erasure' : <>{entry.carrier} · {entry.trackingNumber}</>} · Supplier-reported · Carrier status unknown · Approved revision {entry.revision} · {when(entry.at)}
        {entry.advanceNotice && <><div>Expected arrival {calendarDay(entry.expectedArrival)}</div><ul>{entry.lines.map((shipped: D) => <li key={shipped.line}>{lines.find(line => line.id === shipped.line)?.description} · {shipped.quantity} shipped</li>)}</ul></>}
    </>;
    return <section aria-label="Supplier shipment references"><h4>Supplier shipment references</h4>
        <p>These references do not confirm delivery or record receiving. Purchasing terms and receipt prompts are unchanged.</p>
        {active.length ? <ul className="ruled-list">{active.map(entry => <li key={entry.id}>{reference(entry)}</li>)}</ul> : <p>No supplier shipment references recorded.</p>}
        {entries.length > 0 && <Details label={`Shipment reference history (${entries.length})`}><ol>{entries.map(entry => <li key={entry.id}>{reference(entry)}{entry.correctionOf && <> · Corrects reference {entries.find(prior => prior.id === entry.correctionOf)?.version} · {entry.reason}</>} · Supplier response {entry.response.split(':').at(-1)}</li>)}</ol></Details>}
    </section>;
}
