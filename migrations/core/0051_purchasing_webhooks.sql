CREATE TABLE p_webhook_subscriptions (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  endpoint TEXT NOT NULL,
  request_approved INTEGER NOT NULL CHECK(request_approved IN (0, 1)),
  po_issued INTEGER NOT NULL CHECK(po_issued IN (0, 1)),
  created_at INTEGER NOT NULL,
  revoked_at INTEGER,
  CHECK(request_approved + po_issued > 0)
);

CREATE TABLE p_webhook_deliveries (
  sequence INTEGER PRIMARY KEY,
  subscription_id TEXT NOT NULL REFERENCES p_webhook_subscriptions(id),
  event_id TEXT NOT NULL,
  event_type TEXT NOT NULL CHECK(event_type IN ('request.approved', 'po.issued')),
  body TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'sending', 'failed', 'delivered')),
  due_at INTEGER,
  claim TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  cycle_attempts INTEGER NOT NULL DEFAULT 0,
  last_attempt_at INTEGER,
  last_failure TEXT,
  UNIQUE(subscription_id, event_id)
);

CREATE INDEX p_webhook_due ON p_webhook_deliveries(due_at) WHERE due_at IS NOT NULL;
