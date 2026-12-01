import { evidenceLabel } from './invoice-evidence-labels';
import type { Data, State } from './types';
export function openInvoiceFlags(invoice: Data): Data[] {
    const reviewed = new Set((invoice.riskReviews ?? []).map((r: Data) => r.flag));
    return (invoice.flags ?? []).filter((flag: Data) => !reviewed.has(flag.id));
}

export function publicInvoice(invoice: Data): Data { return publicEvidence(invoice); }

export function publicEvidence(invoice: Data) {
    const {evidenceHash,evidence,...value}=invoice;
    return {...value,...(evidenceHash?{evidenceStatus:{representation:evidence?.representation??'legacy-root-v1',state:evidence?.state??'unmigrated',label:evidenceLabel(evidence)+(invoice.sourceValuesErased?' (source values since erased)':'')}}:{})};
}

export function confirmedInvoiceSource(s: State, invoice: Data) {
    const reading = s.get('invoiceReading:' + invoice.confirmedReading)?.value;
    const source = reading && s.get('invoiceSource:' + reading.source)?.value;
    const file = source && s.get('attachment:' + source.attachment)?.value;
    return invoice.sourceConfirmation === 'confirmed' && !invoice.sourceValuesErased && !invoice.erasure
        && reading?.status === 'confirmed' && reading.invoice === invoice.id && reading.sourceDescriptor.sha256 === invoice.document?.sha256
        && file?.base64 && !file.erasure && file.sha256 === invoice.document?.sha256;
}
