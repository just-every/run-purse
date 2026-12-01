CREATE TABLE p_punchout_sessions (
    id TEXT PRIMARY KEY,
    cookie_hash TEXT NOT NULL UNIQUE,
    operator_id TEXT NOT NULL,
    session_id TEXT NOT NULL,
    catalogue TEXT NOT NULL,
    config_hash TEXT NOT NULL,
    coding TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    cart_hash TEXT,
    cart TEXT,
    request_id TEXT
);
CREATE INDEX p_punchout_expiry ON p_punchout_sessions(expires_at);
