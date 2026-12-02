// Round each share half-up, putting the difference on the first share.
export function splitAmounts(total, weights, fallback) {
    if (!weights.length) return [];
    const sum = BigInt(weights.reduce((value, weight) => value + weight, 0));
    if (!sum) return splitAmounts(total, weights.map(() => 1));
    const amounts = weights.map(weight => Number((BigInt(total) * BigInt(weight) * 2n + sum) / (2n * sum)));
    let difference = total - amounts.reduce((value, amount) => value + amount, 0);
    if (fallback && amounts[0] + difference < 0) return fallback(total, weights);
    // On very small totals the first share can run out of cents to return.
    for (let index = 0; index < amounts.length && difference !== 0; index++) {
        const adjustment = Math.max(difference, -amounts[index]);
        amounts[index] += adjustment;
        difference -= adjustment;
    }
    return amounts;
}
