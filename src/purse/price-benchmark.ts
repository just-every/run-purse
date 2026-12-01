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
    if (line.service || quoted.service || typeof quoted.id !== 'string' || !quoted.id
        || quote.lines.filter((row: Data) => row.id === quoted.id).length !== 1) return false;
    const matches = (candidate: Data) => !candidate.service && comparablePriceLine(candidate, quoted, request.supplier === quote.supplier);
    if (!matches(line)) return false;

    // RFQ responses carry sourceLine. The supplied-quote form preserves the
    // request line's ID. Only fall back to item matching for an unlinked quote.
    const explicitlyLinked = quoted.sourceLine ?? request.lines.find((row: Data) => row.id === quoted.id)?.id;
    return explicitlyLinked ? explicitlyLinked === line.id
        : request.lines.filter(matches).length === 1;
}
