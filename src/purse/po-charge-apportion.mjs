export function apportionSupplied(amount, weights) {
    const sum = weights.reduce((total, weight) => total + BigInt(weight), 0n);
    const denominator = sum || BigInt(weights.length);
    const parts = weights.map((weight, index) => {
        const numerator = BigInt(amount) * (sum ? BigInt(weight) : 1n);
        return { index, value: Number(numerator / denominator), remainder: numerator % denominator };
    });
    let left = amount - parts.reduce((total, part) => total + part.value, 0);
    const ranked = [...parts].sort((a, b) => a.remainder === b.remainder ? a.index - b.index : a.remainder > b.remainder ? -1 : 1);
    for (const part of ranked) {
        if (!left) break;
        part.value++;
        left--;
    }
    return parts.map(part => part.value);
}

/** Stable source-line order and first-allocation remainder cents keep supplied
 * charges exact. No group invents a tax rate or changes the approved currency. */
export function purchaseChargeParts(request) {
    const charges = request.charges ?? [
        ...(request.freightMinor ? [{ id: 'freight', kind: 'freight', description: 'Freight', amountMinor: request.freightMinor }] : []),
        ...(request.taxMinor ? [{ id: 'tax', kind: 'tax', description: 'Supplied tax', amountMinor: request.taxMinor }] : []),
    ];
    const remainingTax = request.lines.map(line => line.lineTaxMinor ?? 0);
    const apportioned = charges.map(charge => {
        const values = apportionSupplied(charge.amountMinor, charge.kind === 'tax' ? remainingTax : request.lines.map(line => line.totalMinor));
        if (charge.kind === 'tax') values.forEach((value, index) => { remainingTax[index] -= value; });
        return values;
    });
    return {charges,apportioned};
}
