// Round each share half-up, putting the difference on the first share.
export function splitAmounts(total, weights) {
    const sum = BigInt(weights.reduce((value, weight) => value + weight, 0));
    const amounts = weights.map(weight => Number((BigInt(total) * BigInt(weight) * 2n + sum) / (2n * sum)));
    let difference = total - amounts.reduce((value, amount) => value + amount, 0);
    // On very small totals the first share can run out of cents to return.
    for (let index = 0; index < amounts.length && difference !== 0; index++) {
        const adjustment = Math.max(difference, -amounts[index]);
        amounts[index] += adjustment;
        difference -= adjustment;
    }
    return amounts;
}
