import type { Data } from './types';

const normalize = (value: unknown) => typeof value === 'string' ? value.trim().toLowerCase().replace(/\s+/g, ' ') : '';

export function comparablePriceLine(item: Data, candidate: Data, sameSupplier: boolean) {
    const unit = normalize(item.unit);
    if (!unit || unit !== normalize(candidate.unit)) return false;
    if (item.catalogue && item.catalogue === candidate.catalogue) return true;

    const sku = normalize(item.partNumber), otherSku = normalize(candidate.partNumber);
    const description = normalize(item.description);
    const sameDescription = Boolean(description && description === normalize(candidate.description));
    return sku || otherSku ? sku === otherSku && (sameSupplier || sameDescription) : sameDescription;
}

export function quoteMatchesRequestLine(request: Data, line: Data, quote: Data, quoted: Data) {
    return !line.service && (!quoted.sourceLine || quoted.sourceLine === line.id)
        && comparablePriceLine(line, quoted, request.supplier === quote.supplier);
}
