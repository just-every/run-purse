import { linePosition } from './orders';
import { notificationPreference } from './notification-preferences';
import { createHash } from 'node:crypto';
import { canReadCommentParent, canReadRecord, mayReadPrivateSupplier } from './access-records';
import { actorStep, pendingApprovalSteps } from './approval-chain';
import { authorizedApproval } from './requests';
import { mayReceive, receiptPrompts } from './receipt-routing';
import { all, get, put, requireThat, roles, text, type Actor, type Data, type State } from './types';

export function approvalRecipient(s: State, a: Actor, request: Data, now = Date.now()): boolean {
    if (request.status !== 'pending' || request.imported || !canReadRecord(s, a, 'request', request)) return false;
    if (request.approvalRoute) return Boolean(actorStep(s, a, request, now));
    try { authorizedApproval(s, a, request, now); return true; } catch { return false; }
}
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const member = (s: State, a: Actor) => requireThat(roles(s, a).length, 'No active business membership', 403);
function primarySource(s:State,request:Data) {
    const head=s.get('notificationRequestHead:'+request.id)?.value;
    if(head && head.revision===request.revision) return head.source;
    const submits=all(s,'audit').filter(e=>e.record===request.id&&e.action==='submit'&&e.revision===request.revision);
    return submits.length===1?submits[0].id:undefined;
}

/** Only native event transitions create recipients. Historical archive rows never acquire new recipients. */
export async function captureNotifications(db: D1Database, before: State, s: State) {
    const changed = (kind: string) => all(s, kind).filter(row => before.get(kind + ':' + row.id)?.revision !== s.get(kind + ':' + row.id)?.revision);
    const requests = changed('request'), mentions = changed('commentNotice').filter(n => !before.has('commentNotice:' + n.id));
    const prompts = changed('receiptPromptEvent').filter(n => !before.has('receiptPromptEvent:' + n.id));

    const operators = (await db.prepare("SELECT id,email,role,version FROM oa_operators WHERE status='active'").all<Data>()).results;
    const directory: Actor[] = operators.map(o => ({ id: o.id, email: o.email, owner: o.role === 'owner', version: o.version, session: '', dev: false }))
        .filter(a => roles(s, a).length > 0);
    const add = (a: Actor, type: string, sourceKind: string, source: Data, recordKind: string, record: Data, detail: Data = {}) => {
        const id = digest([a.id, type, sourceKind, source.id, detail.step ?? '']);
        if (s.has('notification:' + id)) return;
        put(s, 'notification', id, { recipient: a.id, type, sourceKind, source: source.id, recordKind, record: record.id,
            deliveryConsent: notificationPreference(s,a).version > 0, sourceRevision: record.revision ?? null, at: source.at, read: false, dismissed: false, ...detail });
    };
    const newAudits = changed('audit').filter(event => !before.has('audit:' + event.id));
    for (const request of requests) {
        const previous = before.get('request:' + request.id)?.value;
        const events=newAudits.filter(event=>event.record===request.id);
        const submitted=events.find(event=>event.action==='submit');
        if(submitted) put(s,'notificationRequestHead',request.id,{request:request.id,revision:request.revision,source:submitted.id});
        const event=submitted ?? events.find(event=>['approver-edit','buyer-conversion-revision','decision'].includes(event.action)) ?? events.at(-1);
        if(event?.action==='buyer-conversion-revision' && request.status==='pending' && !request.approvalRoute) put(s,'notificationRequestHead',request.id,{request:request.id,revision:request.revision,source:event.id});
        if (!event || request.imported) continue;
        const awayStep = pendingApprovalSteps(s, request).find(step => step.outOfOffice);
        for (const a of directory) {
            if (approvalRecipient(s, a, request)) {
                const step = actorStep(s, a, request)?.id ?? 'primary';
                const priorStep = previous && approvalRecipient(before, a, previous) ? actorStep(before, a, previous)?.id ?? 'primary' : undefined;
                if (!previous || previous.revision !== request.revision || previous.approvalAttempt !== request.approvalAttempt || step !== priorStep)
                    add(a, 'approval-needed', 'audit', event, 'request', request, { step, approvalAttempt: request.approvalAttempt ?? null,
                        ...(awayStep?.id === step ? { outOfOffice: true } : {}) });
            }
            if (a.id === request.requester && ['approver-edit','buyer-conversion-revision'].includes(event.action)) add(a,event.action==='approver-edit'?'approver-edit':'buyer-edit','audit',event,'request',request);
            if (['returned', 'approved'].includes(request.status) && previous?.status !== request.status && a.id === request.requester)
                add(a, request.status, 'audit', event, 'request', request);
        }
    }
    for (const notice of mentions) {
        const a = directory.find(a => a.id === notice.recipient), comment = s.get('comment:' + notice.comment)?.value;
        const record = comment && s.get(comment.kind + ':' + comment.record)?.value;
        if (a && record) add(a, 'comment-mention', 'commentNotice', notice, comment.kind, record, { commentVersion: notice.commentVersion ?? comment.version });
    }
    for (const comment of changed('comment').filter(c => !before.has('comment:' + c.id) && !c.erasure)) {
        const record=s.get(comment.kind+':'+comment.record)?.value;
        if (!record) continue;
        const authors=new Set(all(before,'comment').filter(c => c.kind===comment.kind && c.record===comment.record && !c.erasure).map(c => c.author));
        for (const a of directory) if (a.id!==comment.author && authors.has(a.id) && !mentions.some(n => n.comment===comment.id && n.recipient===a.id))
            add(a,'comment-reply','comment',comment,comment.kind,record,{commentVersion:1});
    }
    for (const event of newAudits.filter(e => e.action==='approval-nudge')) {
        const request=s.get('request:'+event.record)?.value;
        if (request && request.revision===event.revision && (request.approvalAttempt??null)===(event.approvalAttempt??null))
            for (const a of directory) if (approvalRecipient(s,a,request) && (actorStep(s,a,request)?.id??'primary')===event.step)
                add(a,'approver-nudge','audit',event,'request',request,{step:event.step,approvalAttempt:event.approvalAttempt??null,approvalSource:event.approvalSource});
    }
    for (const event of newAudits.filter(e => e.action==='assign-invoice-exception')) {
        const a=directory.find(a => a.id===event.assignee), record=s.get('invoiceException:'+event.exception)?.value;
        if (a && record) add(a,'exception-assigned','audit',event,'invoiceException',record,{assignmentVersion:event.version});
    }
    const orderFollowers = (order: Data) => directory.filter(a => a.id===s.get('request:'+order.request)?.value.requester || a.id===order.issuedBy || a.id===order.buyer);
    for (const event of changed('receipt').filter(e => !before.has('receipt:'+e.id))) {
        const order=s.get('order:'+event.order)?.value;
        if (order && ['receive','correction'].includes(event.event) && order.lines.every((l:Data) => linePosition(s,order.id,l).accepted>=l.q))
            for (const a of orderFollowers(order)) add(a,'delivered','receipt',event,'order',order);
    }
    for (const event of changed('orderAcknowledgment').filter(e => !before.has('orderAcknowledgment:'+e.id))) {
        const order=s.get('order:'+event.order)?.value;
        if (order) for (const a of orderFollowers(order)) add(a,'po-acknowledged','orderAcknowledgment',event,'order',order);
    }
    for (const event of changed('orderChaseEvent').filter(e => !e.erasure && ['accepted','development'].includes(e.outcome?.status) && !['accepted','development'].includes(before.get('orderChaseEvent:'+e.id)?.value.outcome?.status))) {
        const order=s.get('order:'+event.order)?.value;
        if (order) for (const a of orderFollowers(order)) add(a,'chase-sent','orderChaseEvent',event,'order',order);
    }
    for (const event of changed('supplierDocumentReminder').filter(e => !before.has('supplierDocumentReminder:'+e.id))) {
        const supplier=s.get('supplier:'+event.supplier)?.value, document=s.get('supplierDocument:'+event.document)?.value;
        if (supplier && document) for (const a of directory) if (canReadRecord(s,a,'supplierDocument',document)) add(a,'document-expiring','supplierDocumentReminder',{...event,at:event.createdAt},'supplier',supplier);
    }
    for (const event of prompts) {
        const order = s.get('order:' + event.order)?.value, a = directory.find(a => a.email.toLowerCase() === event.receiver.toLowerCase());
        if (a && order) add(a, 'receipt-needed', 'receiptPromptEvent', event, 'order', order);
    }
}

/** No cached source text or purchasing fields enter a notification. Every projection rechecks both source and current scope. */
export function notificationView(s: State, a: Actor, n: Data, now = Date.now()): Data {
    const safe = { id: n.id, type: n.type, at: n.at, read: n.read, dismissed: n.dismissed };
    const record = s.get(n.recordKind + ':' + n.record)?.value, source = s.get(n.sourceKind + ':' + n.source)?.value;
    let accessible = !n.erasure && Boolean(record && source);
    let body: string | undefined;
    let displayRecord = record;
    if (accessible && ['comment-mention','comment-reply'].includes(n.type)) {
        const comment = n.type==='comment-reply'?source:s.get('comment:' + source!.comment)?.value, version = comment?.versions[n.commentVersion - 1];
        accessible = Boolean(comment && !comment.erasure && version && canReadCommentParent(s, a, n.recordKind, record!));
        if (accessible) body = version.body || 'Comment deleted';
    } else if (accessible) {
        const historical = n.recordKind === 'request' ? s.get('revision:' + n.record + ':' + n.sourceRevision)?.value : record;
        displayRecord = historical;
        accessible = Boolean(historical && canReadRecord(s, a, n.recordKind, record!) && canReadRecord(s, a, n.recordKind, historical));
    }
    if (accessible && n.type==='document-expiring') {
        const document = s.get('supplierDocument:' + source!.document)?.value;
        accessible = Boolean(document && canReadRecord(s,a,'supplierDocument',document));
    }
    if (!accessible) return { ...safe, canRead: false, message: 'This notification’s source is no longer available to you.' };
    let actionable = true;
    if (n.type==='exception-assigned') actionable=record!.version===n.assignmentVersion && record!.assignee===a.id && record!.assigneeVersion===a.version;
    if (['approval-needed','approver-nudge'].includes(n.type)) actionable = record!.revision === n.sourceRevision && (record!.approvalAttempt ?? null) === n.approvalAttempt
        && approvalRecipient(s, a, record!, now) && (actorStep(s, a, record!, now)?.id ?? 'primary') === n.step
        && (Boolean(record!.approvalRoute) || primarySource(s,record!) === (n.type==='approver-nudge'?n.approvalSource:n.source));
    if (n.type === 'receipt-needed') actionable = record!.revision === n.sourceRevision && mayReceive(s, a, record!)
        && receiptPrompts(s).some(prompt => prompt.order === record!.id && prompt.receiver.toLowerCase() === a.email.toLowerCase() && prompt.reason === source!.reason);
    if (['returned', 'approved'].includes(n.type)) actionable = record!.revision === n.sourceRevision && record!.status === n.type;
    const order = n.recordKind === 'invoice' || n.recordKind === 'invoiceException' ? record!.order : record!.id;
    const url = n.recordKind === 'request' ? '/app?request=' + encodeURIComponent(record!.id)
        : ['order','invoice','invoiceException'].includes(n.recordKind) ? '/app?tab=Orders&receipt=' + encodeURIComponent(order)
        : n.recordKind === 'supplier' ? '/app?tab=Suppliers&supplier=' + encodeURIComponent(record!.id)
        : '/app?agreement=' + encodeURIComponent(record!.id);
    return { ...safe, canRead: true, actionable, recordKind: n.recordKind, record: n.record, source: n.source,
        sourceRevision: n.sourceRevision, ...(n.commentVersion ? { commentVersion: n.commentVersion } : {}),
        title: displayRecord!.title ?? displayRecord!.number ?? displayRecord!.name ?? displayRecord!.reference ?? 'Purchasing record', url, ...(body ? { body } : {}) };
}
export function notificationList(s: State, a: Actor) {
    member(s, a);
    return all(s, 'notification').filter(n => n.recipient === a.id).sort((a, b) => b.at.localeCompare(a.at) || a.id.localeCompare(b.id)).map(n => notificationView(s, a, n));
}
export function notifications(s: State, a: Actor, op: string, b: Data): Data | undefined {
    if (!['notification-read', 'notification-dismiss'].includes(op)) return;
    member(s, a);
    const n = s.get('notification:' + text(b.id, 'Notification', 64))?.value;
    requireThat(n && n.recipient === a.id, 'Notification unavailable', 404);
    const view = notificationView(s, a, n);
    requireThat(view.canRead, 'Notification source outside your current scope', 403);
    // Monotonic state makes retries inert and prevents a replay from reviving a dismissed item.
    if (!n.read || op === 'notification-dismiss' && !n.dismissed)
        put(s, 'notification', n.id, { ...n, read: true, dismissed: n.dismissed || op === 'notification-dismiss' });
    return notificationView(s, a, get(s, 'notification', n.id));
}

/** Append these statements to the source writer's existing fenced transaction. */
export async function notificationInserts(db: D1Database, before: State, rows: {kind:string;value:Data}[], sourceFence?: {kind:string;id:string;revision:string}) {
    const next=structuredClone(before);
    for (const {kind,value} of rows) put(next,kind,value.id,value);
    await captureNotifications(db,before,next);
    return [...next.values()].filter(r => r.kind==='notification' && !before.has('notification:'+r.id)).map(r => {
        const suffix=sourceFence?" WHERE EXISTS(SELECT 1 FROM p_records WHERE business='main' AND kind=? AND id=? AND revision=?)":'';
        return db.prepare("INSERT OR IGNORE INTO p_records(business,kind,id,revision,value) SELECT 'main','notification',?,?,?"+suffix)
            .bind(r.id,r.revision,JSON.stringify(r.value),...(sourceFence?[sourceFence.kind,sourceFence.id,sourceFence.revision]:[]));
    });
}
