import { validateEntities } from './restore-entities.mjs';
import { validateNotifications } from './restore-notifications.mjs';
import { validateShipmentReferences } from './restore-shipment-references.mjs';
import { validateDeposits } from './restore-deposits.mjs';
import { validateInvoiceExceptionAgent } from './restore-invoice-exception-agent.mjs';
import { validateHistoricalImports } from '../../src/purse/restored-imports.mjs';
import { validateInvoiceExceptions } from './restore-invoice-exceptions.mjs';
import { validateBudgetDispositions } from './restore-budget-disposition.mjs';
import { validateSupplierTax } from './restore-supplier-tax.mjs';
import { validateSupplierCredits } from './restore-supplier-credits.mjs';
import { validateCrossTeamReviews } from './restore-cross-team-reviews.mjs';
import { validateReceivedDates } from './restore-received-dates.mjs';
import { validateSavedReports } from './restore-saved-reports.mjs';
import { validateComments } from './restore-comments.mjs';
import { validateCodingAgent } from './restore-coding-agent.mjs';
import { validateRecurringDiscovery } from './restore-recurring-discovery.mjs';
import { validateRecurringScenarios } from './restore-recurring-scenarios.mjs';
import { validatePantry } from './restore-pantry.mjs';
import { validateOrderSends } from './restore-order-sends.mjs';
import { validateTravel } from './restore-travel.mjs';
import { validateConversionRevisions, validatePurchaseCharges } from './restore-conversion-variance.mjs';
import { validateApprovalChains } from './restore-approval-chain.mjs';
import { validateIntake } from './restore-intake.mjs';
import { validateAdoptionAmendments } from './restore-adoption-amendments.mjs';
import { validateOrderAdoptions } from './restore-order-adoption.mjs';
import { validateSupplierProposals } from './restore-supplier-proposals.mjs';
import { validatePoKinds } from './restore-po-kinds.mjs';
import { validateErasure } from './restore-erasure.mjs';
import { erasedOriginal } from '../../src/purse/erasure-journal.mjs';
import { hasUnsafeProtectedContext } from '../../src/purse/protected-context-fields.mjs';
import { validateAgentValue } from './restore-agent-value.mjs';
import { validateAgreementReadings } from './restore-agreement-readings.mjs';
import { validateAgreementAwards } from './restore-agreement-awards.mjs';
import { validateAgreements } from './restore-agreements.mjs';
import { validateEmailIntakes } from './restore-email-intake.mjs';
import { validateInvoiceInbox } from './restore-invoice-inbox.mjs';
import { validateRfqs } from './restore-rfq.mjs';
import { validateInvoiceReadings } from './restore-invoice-reading.mjs';
import { validateQuoteReadings } from './restore-quote-reading.mjs';
import { validateReceiptRouting } from './restore-receipt-routing.mjs';
import { validateInvoiceRisk } from './restore-invoice-risk.mjs';
import { validateQuoteAwards } from './restore-quote-awards.mjs';
import { canonicalJson, PortabilityError } from '@runeditrun/rer/modules/portability';
import { validatePoDocuments } from './restore-po-documents.mjs';
import { validatePayables } from './restore-payables.mjs';
import { validateOrderLinks } from './restore-order-links.mjs';
import { validateSupplierPerformance } from './restore-supplier-performance.mjs';
import {validatePoGeneration} from './restore-po-generation.mjs';
import { validateSupplierInvoices, validateSupplierInvoiceApprovals } from './restore-supplier-invoice.mjs';
import { validateQuoteAgents } from './restore-quote-agent.mjs';
import { validateOrderThreads } from './restore-order-thread.mjs';
import { validateAgentGovernance } from './restore-agent-governance.mjs';
import { validateOrderChasing } from './restore-order-chasing.mjs';
import { validateSupplierDocuments } from './restore-supplier-documents.mjs';
import { validateAccess } from './restore-access.mjs';
import { validateScim } from './restore-scim.mjs';

const kinds = new Set(['entity','importField','notificationRequestHead','notificationNudgePolicy','notificationMailEvent','notificationPreference','notificationUrgency','notificationDelivery','notification','shipmentReference','depositRule','depositApplication','supplierProposalReview','supplierApprovalPolicy','supplierTaxReview','supplierRma','supplierCredit','supplierCreditApplication','invoiceException','crossTeamReview','savedReport','budgetAssignment','budgetAlert','comment','commentNotice','codingExample','codingReview','invoiceCoding','erasureRetention','poGenerationPolicy','poGenerationEvent','supplierInvoiceSubmission','quoteAgentConsent','quoteAgentReview','orderSupplierResponse','orderThreadMessage','lateOrderNotice','agentPolicy','recurringScenario','recurringScenarioConsent','recurringScenarioDraft','recurringNoticeSend','agreementDisposition','recurringDiscoveryNotice','pantryConfig','pantrySync','orderSend','orderAcknowledgment','travelReleaseRule','travelReleasePolicy','travelRelease','travelExpense','intakeForm','intakeFormDraft','intakeDraft','supplierProposal','orderAdoption','deposit','budget','blanketRelease','recurringSeries','recurringEvent','erasureReceipt','scimUser','scimApprovalTransfer','accessRole','buyerRoleLimit','invoiceEvidenceKey','invoiceEvidenceMigration','invoiceInboxConfig','apInvoiceEmail','valuePolicy','valueSeatImport','valueConfirmation','valueCheckin','agreementReading','agreementReadingEvent','agreementAward','agreement','agreementInvoice','agreementReminder','business','member','supplier','supplierMatchingKey','supplierMerge','catalogue','catalogueBundle','catalogueGrant','policy','delegation','code','request','revision','decision','quote','order','receipt','invoice','attachment','commitment','agentRun','proposedAction','audit','stockroom','orderClosure','supplierOrderEvidence','supplierIssue','supplierDocument','supplierDocumentReminder','supplierDocumentSubmission','orderChasePolicy','orderChaseEvent','payable','cashExpectation','poProfile','quoteAward','receiptRule','receiptPromptEvent','quoteReading','quoteReadingEvent','invoiceSource','invoiceReading','invoiceReadingEvent','rfq','rfqResponse','rfqMailEvent','emailIntake','emailIntakeConfig','emailIntakeMailEvent','invoiceMatchPolicy','approvalAbsence','nonPoPolicy']);
export const check = (value, code) => { if (!value) throw new PortabilityError('purse_' + code, 409); };
export const same = (a, b) => canonicalJson(a) === canonicalJson(b);
export const integer = n => Number.isSafeInteger(n) && n >= 0;
export const money = n => integer(n) && n <= 1e12;
export function quantity(value) {
 check(typeof value === 'string' && /^(0|[1-9]\d{0,8})(\.\d{1,3})?$/.test(value), 'quantity');
 const [whole, fraction = ''] = value.split('.'); const q = Number(whole) * 1000 + Number(fraction.padEnd(3, '0'));
 check(q > 0, 'quantity'); return q;
}
export const amount = (q, unit) => Number((BigInt(q) * BigInt(unit) + 500n) / 1000n);
export function lineAmounts(r, quote = false) {
 check(Array.isArray(r.lines) && r.lines.length > 0 && new Set(r.lines.map(l => l.id)).size === r.lines.length, 'lines');
 for (const l of r.lines) {
  check(typeof l.id === 'string' && l.id.length && quantity(l.quantity) === l.q && money(l.unitMinor) && money(l.totalMinor), 'line_amount');
  check(l.totalMinor === amount(l.q,l.unitMinor), 'line_amount');
  check(integer(l.carriedAccepted ?? 0) && integer(l.carriedCancelled ?? 0) && (l.carriedAccepted ?? 0) + (l.carriedCancelled ?? 0) <= l.q, 'line_carry');
 }
 if (quote) { check((r.freightMinor === null || money(r.freightMinor)) && (r.taxMinor === null || money(r.taxMinor)), 'quote_amount'); return; }
 validatePurchaseCharges(r);
 check(money(r.freightMinor) && money(r.taxMinor) && money(r.totalMinor) && money(r.otherChargesMinor ?? 0), 'total');
 check(r.totalMinor === r.lines.reduce((n,l) => n + l.totalMinor,0) + r.freightMinor + r.taxMinor + (r.otherChargesMinor ?? 0), 'total');
}
const purchaseFields = ['entity','entitySnapshot','charges','otherChargesMinor','purchaseType','travel','valuePromise','supplier','supplierSnapshot','currency','needDate','lines','freightMinor','taxMinor','totalMinor','terms','poDetails'];
export const purchasing = r => Object.fromEntries(purchaseFields.filter(k=>!['entity','entitySnapshot','charges','otherChargesMinor','purchaseType','travel','poDetails','valuePromise'].includes(k)||Object.hasOwn(r,k)).map(k => [k,k==='travel'?Object.fromEntries(Object.entries(r[k]).filter(([field])=>!['closedAt','expenseReport'].includes(field))):r[k]]));

// Generic JSON rows have no SQL foreign keys. Validate the complete staged graph
// read-only before Base writes any destination records or objects.
export function validatePurchasingArchive(rows) {
 validateErasure(rows,check);
 const records = new Map();
 for (const row of rows) {
  let value; try { value = JSON.parse(row.value); } catch { check(false,'record_json'); }
  check(!['scimConfig','scimCredential'].includes(row.kind),'scim_authority');
  check(!hasUnsafeProtectedContext(row.kind,value),'protected_context');
  check(row.business === 'main' && kinds.has(row.kind) && value?.id === row.id && typeof row.revision === 'string' && row.revision.length, 'record');
  const key = JSON.stringify([row.kind,row.id]); check(!records.has(key),'duplicate_record'); records.set(key,value);
 }
 const get = (kind,id) => { const v = records.get(JSON.stringify([kind,id])); check(v,kind + '_link'); return v; };
 const all = kind => rows.filter(r => r.kind === kind).map(r => get(kind,r.id));
 if (!rows.length) return true;
 check(all('business').length === 1, 'business'); get('business','main');
 validateEntities(all,get,check,same);
 validateAccess(all,get);
 validateDeposits(all,get,check,same);
 validateHistoricalImports(all,get,check);
 validateSupplierTax(all,get,check,same);
 validateSupplierProposals(all,get,check);
 validateSupplierCredits(all,get,check);
 validateSavedReports(all,check);
 validateComments(all,get,check,same);
 validateNotifications(all,get,check);
 for (const window of all('approvalAbsence')) {
  check(Number.isSafeInteger(window.version) && window.version > 0 && typeof window.enabled === 'boolean', 'approval_absence');
  if (window.enabled) check(typeof window.delegate === 'string' && typeof window.delegateId === 'string' && window.delegateId !== window.id
    && Number.isSafeInteger(window.delegateVersion) && typeof window.timezone === 'string' && typeof window.start === 'string' && typeof window.end === 'string'
    && Date.parse(window.startsAt) < Date.parse(window.endsAt), 'approval_absence_window');
 }
 validateInvoiceExceptions(all,get,check,same);
 validateCrossTeamReviews(all,get,check,same);
 for (const assignment of all('budgetAssignment')) {
  const policy=get('policy',assignment.policy);
  check(assignment.id===policy.id && policy.budgetPeriod && typeof assignment.ownerEmail==='string' && get('member',assignment.ownerEmail),'budget_assignment');
  check(Array.isArray(assignment.thresholds) && assignment.thresholds.length<=10 && new Set(assignment.thresholds).size===assignment.thresholds.length && assignment.thresholds.every(percent=>Number.isInteger(percent)&&percent>0&&percent<=100),'budget_thresholds');
 }
 for (const alert of all('budgetAlert')) {
  const policy=get('policy',alert.policy);
  check(typeof alert.ownerEmail==='string' && get('member',alert.ownerEmail) && Number.isInteger(alert.percent) && alert.percent>0 && alert.percent<=100 && money(alert.amountMinor) && integer(alert.usedMinor) && alert.currency===policy.currency && Number.isFinite(Date.parse(alert.at)),'budget_alert');
 }
 validateRecurringScenarios(all,get,check,rows);
 validateRecurringDiscovery(all,get,check);
 validateApprovalChains(all,get,check,same);
 validateTravel(all,get,check,same);
 validateOrderSends(all,get,check);
 validateShipmentReferences(all,get,check);
 validateConversionRevisions(all,get);
 validateIntake(all,get,check);
 validateScim(all,get,rows);
 for (const kind of ['request','revision','order']) for (const r of all(kind)) {
  if (r.purchaseType !== 'travel') get('supplier',r.supplier); lineAmounts(r);
  if (!r.imported && r.purchaseType !== 'travel') {
   const identity = r.supplierSnapshot;
   check(identity?.id === r.supplier && typeof identity.name === 'string' && identity.name.trim().length && Array.isArray(identity.contacts) && typeof identity.contractRef === 'string', 'supplier_identity');
   check(identity.contacts.every(c => typeof c.name === 'string' && typeof c.email === 'string'),'supplier_contacts');
  }
  for (const l of r.lines) if (l.catalogue) get('catalogue',l.catalogue);
  if (r.imported) check(r.adoption && kind === 'order' ? !r.issuedAt && ['adopted','amendment-pending','amended','closed','cancelled'].includes(r.status) : r.status === 'imported' && !r.issuedAt && r.policy === null, 'import_authority');
 }
 for (const r of all('request').filter(r => !r.imported)) {
  const snapshot = get('revision',r.id + ':' + r.revision);
  check(snapshot.request === r.id && same(purchasing(snapshot),purchasing(r)), 'request_revision');
  if (r.policy) get('policy',r.policy);
  if (r.amends) check(get('order',r.amends).request === r.id,'amendment_link');
 }
 for (const r of all('revision')) {
  const request = get('request',r.request);
  check(r.id === r.request + ':' + r.revision && Number.isSafeInteger(r.revision) && r.revision > 0 && r.revision <= request.revision, 'revision_link');
 }
 for (const d of all('decision')) {
  get('revision',d.request + ':' + d.revision); get('policy',d.policy);
  if (d.delegation) check(get('delegation',d.delegation).policy === d.policy,'decision_delegation');
 }
 for (const kind of ['catalogue','quote']) for (const r of all(kind)) { get('supplier',r.supplier); if (kind === 'quote') { get('revision',r.request + ':' + r.revision); lineAmounts(r,true); } }
 for (const supplier of all('supplier')) if (supplier.mergedInto) {
  const seen = new Set([supplier.id]); let target = get('supplier',supplier.mergedInto);
  while (target.mergedInto) { check(!seen.has(target.id),'supplier_merge_cycle'); seen.add(target.id); target = get('supplier',target.mergedInto); }
  check(!seen.has(target.id) && supplier.status === 'merged' && all('supplierMerge').some(m => m.source === supplier.id && m.target === supplier.mergedInto),'supplier_merge_alias');
 }
 for (const merge of all('supplierMerge')) { check(get('supplier',merge.source).mergedInto === merge.target,'supplier_merge_link');get('supplier',merge.target);check(typeof merge.reason === 'string' && merge.reason.trim() && typeof merge.actor === 'string' && Number.isFinite(Date.parse(merge.at)),'supplier_merge'); }
 for (const matchingKey of all('supplierMatchingKey')) check(matchingKey.id === 'main' && (/^[a-f0-9]{64}$/.test(matchingKey.secret) || matchingKey.secret === null && matchingKey.notRestored === true), 'supplier_matching_key');
 for (const supplier of all('supplier')) if (supplier.matching && Object.keys(supplier.matching).length) { get('supplierMatchingKey','main'); check(Object.entries(supplier.matching).every(([k,v]) => ['tin','bank'].includes(k) && typeof v === 'string' && /^[a-f0-9]{64}$/.test(v)), 'supplier_matching'); }
 for (const supplier of all('supplier')) {
  const change = supplier.bankChange;
  if (change === undefined) continue;
  check(change && /^[0-9a-f-]{36}$/.test(change.id) && Array.isArray(change.knownContacts)
    && change.knownContacts.every(hash => typeof hash === 'string' && /^[0-9a-f]{64}$/.test(hash)), 'supplier_bank_change');
  const events = all('audit').filter(event => event.record === supplier.id && event.change === change.id);
  const hasEvent = (action, actor, contact) => typeof actor === 'string'
    && events.some(event => event.action === action && event.actor === actor && event.contact === contact);
  check(hasEvent('protected-store', change.submittedBy) && (change.at === undefined || Number.isFinite(Date.parse(change.at))), 'supplier_bank_submission');
  if (change.callback !== undefined) {
   const callback = change.callback;
   check(callback && Number.isFinite(Date.parse(callback.at)) && Number.isSafeInteger(callback.contact)
     && callback.contact >= 0 && callback.contact < change.knownContacts.length
     && hasEvent('supplier-bank-callback', callback.actor, callback.contact), 'supplier_bank_callback');
  }
  if (change.signoff !== undefined) {
   const signoff = change.signoff;
   check(signoff && change.callback && Date.parse(signoff.at) >= Date.parse(change.callback.at)
     && signoff.actor !== change.submittedBy && signoff.actor !== change.callback.actor
     && hasEvent('supplier-bank-signoff', signoff.actor), 'supplier_bank_signoff');
  }
 }
 for (const grant of all('catalogueGrant')) check(get('member',grant.email).email === grant.email && grant.id === grant.email, 'catalogue_grant');
 for (const record of [...all('catalogue'),...all('catalogueBundle')]) if (record.access) for (const field of ['departments','locations','entities','roles']) check(Array.isArray(record.access[field]) && record.access[field].every(v => typeof v === 'string'), 'catalogue_access');
 for (const bundle of all('catalogueBundle')) {
  check(Array.isArray(bundle.items) && bundle.items.length > 0 && bundle.items.length <= 100 && new Set(bundle.items.map(i => i.catalogue)).size === bundle.items.length, 'catalogue_bundle');
  for (const item of bundle.items) { get('catalogue',item.catalogue); quantity(item.quantity); }
 }
 for (const d of all('delegation')) get('policy',d.policy);
 for (const e of all('commitment')) { get('revision',e.request + ':' + e.revision); get('policy',e.policy); check(Number.isSafeInteger(e.amountMinor),'commitment_amount'); if(e.budgetAllocations){check(Array.isArray(e.budgetAllocations)&&e.budgetAllocations.reduce((sum,share)=>sum+share.amountMinor,0)===e.amountMinor,'commitment_allocations');for(const share of e.budgetAllocations){check(Number.isSafeInteger(share.amountMinor),'commitment_allocation');check(get('policy',share.policy).currency===e.currency,'commitment_allocation_currency');}} }
 for (const a of all('attachment')) {
  check(a.privateSupplierDocument === undefined || typeof a.privateSupplierDocument === 'boolean' && (!a.privateSupplierDocument || a.kind === 'supplier'),'supplier_document_private');
  check(['supplierCredit','crossTeamReview','comment','travelExpense','intakeDraft','request','supplier','order','invoice','invoiceSource','agreement'].includes(a.kind),'attachment_kind'); get(a.kind,a.record);
  check(all('audit').some(e => e.action === 'attachment' && e.attachment === a.id && e.record === a.record),'attachment_link');
  check(typeof a.base64 === 'string','attachment_bytes');
  let bytes; try { bytes = atob(a.base64); } catch { check(false,'attachment_bytes'); }
  check((bytes.length === a.size || erasedOriginal(all,a)) && a.size <= 1000000,'attachment_size');
 }
 // Drafting citations are historical. A reviewed import undo can remove a cited purchase.
 for (const r of all('agentRun')) if (r.agent !== 'AGENT-001') for (const ref of r.references) get(ref.kind,ref.id);
 for (const p of all('proposedAction')) {
  const run=get('agentRun',p.run);
  if (run.agent !== 'AGENT-001') for (const ref of p.references) get(ref.kind,ref.id);
  else check(run.proposals?.[0]?.id===p.id,'intake_drafting_proposal_link');
 }
 for (const stock of all('stockroom')) {
  get('catalogue',stock.catalogue);
  if (stock.request) get('request',stock.request);
  check(quantity(stock.reorderPoint) === stock.reorderPointQ && quantity(stock.replenishTo) === stock.replenishToQ && stock.replenishToQ >= stock.reorderPointQ,'stockroom_quantity');
  check(stock.count === null ? stock.countQ === null : typeof stock.count === 'string' && (stock.count === '0' ? stock.countQ === 0 : quantity(stock.count) === stock.countQ),'stockroom_count');
 }
 validateBudgetDispositions(all,get,check,same);
 validateReceivedDates(all,get,check);
 validatePoKinds(all,get,check,same);
 validateOrderAdoptions(all,get);
 validateAdoptionAmendments(all,get,check);
 validateAgentValue(all,get,check,rows);
 validateAgreements(all,get,check,same);
 validateAgreementReadings(all,get,check,same);
 validateAgreementAwards(all,get,check,same);
 validateRfqs(all,get,check);
 validateEmailIntakes(all,get,check);
 validateInvoiceInbox(all,get,check);
 validateInvoiceReadings(all,get,check);
 validateQuoteReadings(all,get,check);
 validateReceiptRouting(all,get,check);
 validateInvoiceRisk(all,get,check); validateQuoteAwards(all,get,check); validatePayables(all,get,check); validatePantry(all,get,check); validateOrderLinks({get,all}); validateSupplierPerformance({get,all}); validateSupplierDocuments(all,get,check); validatePoDocuments(all,get); validateOrderChasing(all,get,check); validateAgentGovernance(all,get,check); validateCodingAgent(all,get,check); validateInvoiceExceptionAgent(all,get,check); validateOrderThreads(all,get,check); validateQuoteAgents(all,get,check); validateSupplierInvoices(all,get,check); validateSupplierInvoiceApprovals(all,get,check); validatePoGeneration(all,get,check); return true;
}
