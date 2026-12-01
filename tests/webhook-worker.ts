import type { Bindings } from '../src/auth.server';
import { runWebhookDeliveries } from '../src/purse/webhook-delivery';
import worker from './purse-worker';

export default {
    ...worker,
    scheduled(event: ScheduledController, env: Bindings, ctx: ExecutionContext) {
        ctx.waitUntil(runWebhookDeliveries(env, event.scheduledTime));
    },
};
