import { unrestrictedAccess } from './access-audit';
import { accrualReport } from './accrual-report';
import { receiptDay } from './receipt-routing';
import { pantryCall, type PantryCredential, type PantryJournal } from './pantry-client';
import { date, requireThat, text, type Actor, type Data, type State } from './types';
import type { Bindings } from '../auth.server';

const accrualPermissions = ['accrual.post', 'report.read', 'po.read', 'invoice.read'];
export const canPostAccrual = (s: State, a: Actor) => accrualPermissions.every(permission => unrestrictedAccess(s, a, permission));

type Coding = { glAccount: string; department: string; location: string; class: string; project: string };
type Account = { id: string; code: string; name: string };
type Debit = { account: Account; coding: Coding; amountMinor: number };
export type AccrualPostingPlan = {
    period: string; reversalDate: string; entity: 'main'; currency: 'USD'; origin: string;
    amountMinor: number; liability: Account; debits: Debit[];
};
export type AccrualPosting = {
    plan: AccrualPostingPlan; reference: string; approvedBy: string; reason: string;
    journalId?: string; reversalId?: string;
};
export const accrualPosting = (s: State, period: string) => s.get('accrualPosting:' + period)?.value as AccrualPosting | undefined;

function usdCodingTotals(report: ReturnType<typeof accrualReport>) {
    const totals = new Map<string, { coding: Coding; amountMinor: number }>();
    for (const row of report.rows) {
        if (row.currency !== 'USD' || row.entity && row.entity !== 'main' || !row.accrualMinor) continue;
        const { glAccount, department, location, class: glClass, project } = row;
        const coding = { glAccount, department, location, class: glClass, project };
        const key = JSON.stringify(coding), amountMinor = (totals.get(key)?.amountMinor ?? 0) + row.accrualMinor;
        totals.set(key, { coding, amountMinor });
    }
    return totals;
}

export function accrualDifferences(posting: AccrualPosting, report: ReturnType<typeof accrualReport>) {
    const totals = usdCodingTotals(report);
    for (const { coding, amountMinor } of posting.plan.debits) {
        const key = JSON.stringify(coding);
        totals.set(key, { coding, amountMinor: (totals.get(key)?.amountMinor ?? 0) - amountMinor });
    }
    return [...totals.values()].filter(row => row.amountMinor !== 0);
}

export async function planAccrual(env: Bindings, s: State, a: Actor, credential: PantryCredential,
    period: string, liabilityCode: string): Promise<AccrualPostingPlan> {
    requireThat(period <= receiptDay(s, Date.now()), 'Choose a month end that has arrived in your business timezone', 409);
    const next = new Date(period + 'T00:00:00Z');
    next.setUTCDate(next.getUTCDate() + 1);
    requireThat(next.getUTCDate() === 1, 'Pantry accruals require the last day of a calendar month');
    const reversalDate = date(next.toISOString().slice(0, 10), 'Reversal date');
    const totals = [...usdCodingTotals(accrualReport(s, a, { cutoff: period })).entries()].sort(([left], [right]) => left.localeCompare(right));
    const amountMinor = totals.reduce((sum, [, row]) => sum + row.amountMinor, 0);
    requireThat(amountMinor > 0 && Number.isSafeInteger(amountMinor), 'No postable USD accrual for this period in the native entity', 409);
    const chart = await pantryCall(env, credential, '/state');
    requireThat(Array.isArray(chart.accounts), 'Pantry account list is unavailable', 502);
    function account(code: string, types: string[], label: string): Account {
        const matches = chart.accounts.filter((entry: Data) => entry.active && entry.code === code && types.includes(entry.type));
        requireThat(matches.length === 1 && typeof matches[0].id === 'string' && !!matches[0].id,
            label + ' must match one active Pantry account code' + (code ? ' (' + code + ')' : ''), 409);
        return { id: matches[0].id, code, name: text(matches[0].name, 'Pantry account name', 200) };
    }
    const liability = account(liabilityCode, ['liability'], 'Accrued liabilities');
    const debits = totals.map(([, { coding, amountMinor }]) => ({
        account: account(coding.glAccount, ['expense', 'asset', 'cost-of-goods-sold'], 'Purse expense or asset GL'),
        coding, amountMinor,
    }));
    requireThat(debits.every(debit => debit.account.id !== liability.id), 'Expense and liability accounts must differ', 409);
    return { period, reversalDate, entity: 'main', currency: 'USD', origin: credential.origin, amountMinor, liability, debits };
}

export function accrualJournal(posting: AccrualPosting, reversal: boolean): PantryJournal {
    const { plan, reference } = posting;
    const lines = plan.debits.map(({ account, coding, amountMinor }) => ({
        accountId: account.id, debitMinor: amountMinor, creditMinor: 0,
        memo: [coding.department, coding.location, coding.class, coding.project].filter(Boolean).join(' · ') || 'Received not billed',
    }));
    lines.push({ accountId: plan.liability.id, debitMinor: 0, creditMinor: plan.amountMinor, memo: 'Accrued liabilities' });
    return reversal
        ? { reference: reference + ':reversal', date: plan.reversalDate,
            lines: lines.map(line => ({ ...line, debitMinor: line.creditMinor, creditMinor: line.debitMinor })) }
        : { reference, date: plan.period, lines };
}
