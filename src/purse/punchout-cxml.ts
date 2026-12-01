import { DOMParser } from '@xmldom/xmldom';
import { readStream } from '../inbound-mail.server.mjs';
import { moneyInput } from './money';
import { extended, Fault, minor, quantity, requireThat, text } from './types';

type Element = NonNullable<ReturnType<DOMParser['parseFromString']>['documentElement']>;
type Credential = { domain: string; identity: string };
export type SetupCredentials = { from: Credential; to: Credential; sharedSecret: string };

const escapeXml = (value: string) => value.replace(/[<>&"']/g, char => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' }[char]!));
const credential = ({ domain, identity }: Credential) => `<Credential domain="${escapeXml(domain)}"><Identity>${escapeXml(identity)}</Identity></Credential>`;

export function setupRequest(config: SetupCredentials, buyerCookie: string, returnUrl: string) {
    const sender = credential(config.from).replace('</Credential>', `<SharedSecret>${escapeXml(config.sharedSecret)}</SharedSecret></Credential>`);
    return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE cXML SYSTEM "https://xml.cxml.org/schemas/cXML/1.2.067/cXML.dtd">
<cXML payloadID="${crypto.randomUUID()}@purse" timestamp="${new Date().toISOString()}">
<Header><From>${credential(config.from)}</From><To>${credential(config.to)}</To>
<Sender>${sender}<UserAgent>Purse</UserAgent></Sender></Header>
<Request><PunchOutSetupRequest operation="create"><BuyerCookie>${buyerCookie}</BuyerCookie>
<BrowserFormPost><URL>${escapeXml(returnUrl)}</URL></BrowserFormPost>
</PunchOutSetupRequest></Request></cXML>`;
}

const badXml = () => new Fault(400, 'Invalid PunchOut cXML');

async function readBody(request: Request | Response, max: number) {
    let bytes: Uint8Array;
    try { bytes = await readStream(request.body, max); }
    catch { throw new Fault(413, 'PunchOut message is missing or too large'); }
    try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
    catch { throw badXml(); }
}

function cxml(source: string) {
    // Accept the ordinary cXML SYSTEM declaration. Never parse a DTD or its entities.
    const xml = source.replace(/<!DOCTYPE\s+cXML\s+SYSTEM\s+(?:"[^"<>]*"|'[^'<>]*')\s*>/, '');
    requireThat(!/<!DOCTYPE|<!ENTITY/i.test(xml), 'Unsupported PunchOut XML declaration');
    let root: Element | null;
    try {
        root = new DOMParser({ onError: () => { throw badXml(); } }).parseFromString(xml, 'application/xml').documentElement;
    } catch {
        throw badXml();
    }
    requireThat(root?.nodeName === 'cXML' && !root.namespaceURI, 'Expected a cXML document');
    return root;
}

function elements(parent: Element) {
    return Array.from(parent.childNodes).filter((node): node is Element => node.nodeType === 1);
}
function children(parent: Element, name: string) {
    return elements(parent).filter(node => node.nodeName === name && !node.namespaceURI);
}

function child(parent: Element, name: string) {
    const matches = children(parent, name);
    requireThat(matches.length === 1, 'Expected one cXML ' + name);
    return matches[0];
}

function value(node: Element, max = 2000) {
    requireThat(elements(node).length === 0, 'Expected text in cXML ' + node.nodeName);
    return text(node.textContent, 'cXML ' + node.nodeName, max);
}

export async function setupResponse(response: Response) {
    const result = child(cxml(await readBody(response, 64_000)), 'Response');
    requireThat(child(result, 'Status').getAttribute('code') === '200', 'Supplier declined PunchOut setup');
    return value(child(child(child(result, 'PunchOutSetupResponse'), 'StartPage'), 'URL'));
}

function price(node: Element) {
    const currency = node.getAttribute('currency');
    requireThat(currency && /^[A-Z]{3}$/.test(currency), 'PunchOut money requires a three-letter currency');
    const amount = value(node, 50);
    requireThat(/^\d+(?:\.\d+)?$/.test(amount), 'Invalid PunchOut amount');
    // Accept supplier prices with extra decimal places only when they are exact cents.
    const unitMinor = moneyInput({ amount: amount.replace(/(\.\d{2})0+$/, '$1') }, 'amount', 'minor', 'PunchOut amount');
    return { currency, unitMinor };
}

export async function returnCart(request: Request) {
    requireThat(request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() === 'application/x-www-form-urlencoded',
        'Use a cXML browser form POST', 415);
    const form = new URLSearchParams(await readBody(request, 750_000));
    const urlencoded = form.getAll('cXML-urlencoded'), base64 = form.getAll('cXML-base64');
    requireThat(urlencoded.length + base64.length === 1, 'Provide one cXML cart');
    let source = urlencoded[0];
    if (base64.length) {
        try { source = new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(atob(base64[0]), char => char.charCodeAt(0))); }
        catch { throw badXml(); }
    }
    requireThat(new TextEncoder().encode(source).byteLength <= 250_000, 'PunchOut cart is too large', 413);

    const order = child(child(cxml(source), 'Message'), 'PunchOutOrderMessage');
    const buyerCookie = value(child(order, 'BuyerCookie'), 64);
    const header = child(order, 'PunchOutOrderMessageHeader');
    requireThat(['create', 'inspect', 'edit'].includes(header.getAttribute('operationAllowed') ?? 'create'), 'Invalid PunchOut cart operation');
    const reported = price(child(child(header, 'Total'), 'Money'));
    const { currency } = reported;
    const omitted = new Set<string>();
    const reportOther = (node: Element, imported: string[]) => {
        for (const field of elements(node)) {
            if (!field.namespaceURI && imported.includes(field.nodeName)) continue;
            // Report standard-shaped field names without copying their values.
            omitted.add(!field.namespaceURI && /^[A-Z][a-zA-Z0-9]{0,39}$/.test(field.nodeName)
                ? node.nodeName + '/' + field.nodeName : node.nodeName + '/extension');
        }
    };
    reportOther(order, ['BuyerCookie', 'PunchOutOrderMessageHeader', 'ItemIn']);
    reportOther(header, ['Total', 'Shipping', 'Tax']);
    reportOther(child(header, 'Total'), ['Money']);
    const charge = (name: string) => {
        const rows = children(header, name);
        if (!rows.length) return 0;
        const chargeNode = child(header, name);
        reportOther(chargeNode, ['Money']);
        const amount = price(child(chargeNode, 'Money'));
        requireThat(amount.currency === currency, 'PunchOut cart currencies must match');
        return amount.unitMinor;
    };
    const items = children(order, 'ItemIn');
    requireThat(items.length > 0 && items.length <= 100, 'PunchOut cart must contain 1–100 items');
    const lines = items.map(item => {
        const qty = item.getAttribute('quantity') ?? '';
        quantity(qty);
        const id = child(item, 'ItemID');
        const detail = child(item, 'ItemDetail');
        const unitPrice = child(detail, 'UnitPrice');
        const amount = price(child(unitPrice, 'Money'));
        requireThat(amount.currency === currency, 'PunchOut cart currencies must match');
        reportOther(item, ['ItemID', 'ItemDetail']);
        reportOther(id, ['SupplierPartID']);
        reportOther(detail, ['UnitPrice', 'Description', 'UnitOfMeasure']);
        reportOther(unitPrice, ['Money']);
        const part = child(id, 'SupplierPartID');
        value(part, 200);
        return {
            partNumber: part.textContent!,
            description: value(child(detail, 'Description')),
            unit: value(child(detail, 'UnitOfMeasure'), 100),
            quantity: qty,
            unitMinor: amount.unitMinor,
        };
    });
    const freightMinor = charge('Shipping'), taxMinor = charge('Tax');
    const subtotal = lines.reduce((sum, line) => sum + extended(quantity(line.quantity), line.unitMinor), 0);
    const total = minor(subtotal + freightMinor + taxMinor, 'PunchOut cart total');
    requireThat(reported.unitMinor === subtotal || reported.unitMinor === total,
        'PunchOut reported total differs from the lines and charges');
    // Line-level charges cannot be silently discarded or allocated twice.
    requireThat(!['ItemIn/Shipping', 'ItemIn/Tax', 'ItemDetail/Shipping', 'ItemDetail/Tax'].some(field => omitted.has(field)),
        'PunchOut cart must provide shipping and tax at the cart level');
    const omittedFields = [...omitted].sort();
    requireThat(omittedFields.length <= 30, 'PunchOut cart has too many unsupported fields');
    return { buyerCookie, cart: { currency, lines, freightMinor, taxMinor, reportedTotalMinor: reported.unitMinor, omittedFields } };
}

export type PunchoutCart = Awaited<ReturnType<typeof returnCart>>['cart'];
