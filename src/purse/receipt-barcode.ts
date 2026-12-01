export function receiptBarcodeKey(value: unknown): string | undefined {
    if (typeof value !== 'string') return;
    const code = value.trim();
    if (/^(?:\d{8}|\d{12,14})$/.test(code)) return code.padStart(14, '0');
}
