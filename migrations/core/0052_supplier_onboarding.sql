CREATE TABLE p_supplier_onboarding_links (
    hash TEXT PRIMARY KEY,
    proposal TEXT NOT NULL UNIQUE,
    proposal_revision TEXT NOT NULL,
    supplier_revision TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    consumed_at INTEGER
);
