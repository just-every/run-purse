import type { Data, State } from './types';

export function orderSendId(order: string, attempt = 1) {
    const first = 'order-send:' + order;
    return attempt === 1 ? first : first + ':' + attempt;
}

export function orderSendAttempts(state: State, order: string) {
    const attempts: Data[] = [];
    for (let attempt = 1; ; attempt++) {
        const row = state.get('orderSend:' + orderSendId(order, attempt));
        if (!row) return attempts;
        attempts.push(row.value);
    }
}

export function canResendOrderChange(event: Data, now = Date.now()) {
    // Changes sent before initial PO sending was introduced have no mode.
    if (event.mode !== undefined && event.mode !== 'change' || event.acknowledgment || event.erasure || !event.pdf?.base64) return false;
    // A claim starts as uncertain. Give the bounded native mail call time to
    // settle, while allowing recovery from a Worker that stopped after claiming.
    if (event.status === 'uncertain') return Boolean(event.outcomeAt) || Date.parse(event.at) + 60_000 <= now;
    return ['rejected', 'rate_limited', 'unavailable'].includes(event.status) || Date.parse(event.expiresAt) <= now;
}
