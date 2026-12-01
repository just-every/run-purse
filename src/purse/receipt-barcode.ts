export function receiptBarcodeKey(value: unknown): string | undefined {
    if (typeof value !== 'string') return;
    const code = value.trim();
    if (!/^(?:\d{8}|\d{12,14})$/.test(code)) return;
    const key = code.padStart(14, '0');
    // From the right, the check digit has weight 1 and the weights alternate 1 and 3.
    const total = Array.from(key).reduce((sum, digit, index) => sum + Number(digit) * (index % 2 === 0 ? 3 : 1), 0);
    if (total % 10 === 0) return key;
}
