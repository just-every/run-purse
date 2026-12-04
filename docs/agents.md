# Purse MCP tools

Generated from `agent-surface.json`. For sign-in, grants and approval rules, see [Company agents in Purse](AGENT-DOOR.md).

| Tool | Scope | Classes | Native clauses |
| --- | --- | --- | --- |
| `purse.catalogue.upsert` | `purchasing:write` | standard | PUR-003, CATALOG-001 |
| `purse.invoices.capture` | `purchasing:write` | standard | PUR-011, INVOICE-003 |
| `purse.orders.convert` | `purchasing:write` | standard | PUR-008 |
| `purse.orders.issue` | `purchasing:write` | money, commitment | PUR-009 |
| `purse.orders.position` | `purchasing:read` | standard | PUR-010, PUR-017 |
| `purse.preparations.create` | `purchasing:write` | standard | AGENT-001, AGENT-002, AGENT-004, AGENT-009, AGENT-010 |
| `purse.preparations.edit` | `purchasing:write` | standard | AGENT-010 |
| `purse.preparations.propose` | `purchasing:write` | standard | AGENT-010 |
| `purse.quotes.compare` | `purchasing:read` | standard | PUR-005 |
| `purse.quotes.record` | `purchasing:write` | standard | PUR-005 |
| `purse.receipts.record` | `purchasing:write` | standard | PUR-010 |
| `purse.records.list` | `purchasing:read` | standard, sensitive | PUR-017, SECURITY-001 |
| `purse.records.read` | `purchasing:read` | standard, sensitive | PUR-017, SECURITY-001 |
| `purse.requests.amend_draft` | `purchasing:write` | standard | PUR-004 |
| `purse.requests.awaiting_decision` | `purchasing:read` | standard, sensitive | PUR-007, PUR-017 |
| `purse.requests.create` | `purchasing:write` | standard | PUR-004, INTAKE-001 |
| `purse.requests.decide` | `purchasing:write` | standard, money, commitment | PUR-007, PUR-006 |
| `purse.requests.submit` | `purchasing:write` | standard | PUR-006 |
| `purse.suppliers.upsert` | `purchasing:write` | standard | PUR-002, SUPPLIER-003, SUPPLIER-007 |
| `purse.workspace.snapshot` | `purchasing:read` | standard | PUR-017, AUDIT-001 |
