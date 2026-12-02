import { openInvoiceFlags } from '../purse/invoice-status';
import { paymentTerms } from '../purse/payment-terms';
import { Form, Field, Table, Details, money, type D } from './shared';
function UseTaxReview({ data, mutate }: { data: D; mutate: (op: string, b: D) => Promise<any> }) {
    const invoices = data.invoice.filter((invoice: D) => invoice.useTaxEligible);
    if (!invoices.length) return null;
    return <section className="panel">
        <h3>Use-tax review</h3>
        <Details label="Review untaxed invoice lines">
            <p>Flag taxable lines from confirmed invoices with zero supplier tax. The accounting CSV includes the flag and the supplier balance stays the same.</p>
            {invoices.map((invoice: D) => {
                const order = data.order.find((order: D) => order.id === invoice.order);
                const reading = data.invoiceReading.find((reading: D) => reading.id === invoice.confirmedReading);
                return <section className="invoice" key={invoice.id}>
                    <h4>{[invoice.reference, order?.number ?? reading?.poNumber?.value, money(invoice.totalMinor, invoice.currency)].filter(Boolean).join(' · ')}</h4>
                    {invoice.allocations.map((allocation: D, index: number) => {
                        const position = order?.lines.findIndex((line: D) => line.id === allocation.line) ?? -1;
                        const line = order?.lines[position];
                        const shipTo = line?.shipTo || order?.documentProfile?.shipTo?.address;
                        // Confirmation stores one allocation per item in the reading's item order.
                        const description = reading?.lines[index]?.description?.value ?? line?.description ?? allocation.line;
                        const review = invoice.useTaxReviews?.find((review: D) => review.line === allocation.line);
                        const input = { invoice: invoice.id, line: allocation.line, version: invoice.useTaxVersion ?? 0 };
                        return <section key={allocation.line} aria-label={description}>
                            <h5>{description}</h5>
                            <p>{position >= 0 && <>PO line {position + 1} · </>}Quantity {allocation.quantity} · {money(allocation.amountMinor, invoice.currency)}</p>
                            {line && line.description !== description && <p>PO description · {line.description}</p>}
                            {shipTo && <p>PO ship-to · {shipTo}</p>}
                            {review?.accrue
                                ? <p>Flagged for use-tax accrual · {review.jurisdiction} · {review.reason}</p>
                                : <p>No use-tax flag{review && <> · {review.reason}</>}</p>}
                            {invoice.mayReview && <Details label={review?.accrue ? 'Change use-tax flag' : 'Review this line'}>
                                <Form key={review?.version ?? 0} label={review?.accrue ? 'Update use-tax flag' : 'Flag for use-tax accrual'}
                                    initial={{ ...input, accrue: true }} onSubmit={b => mutate('invoice-use-tax-review', b)}>
                                    <Field label="Ship-to jurisdiction" name="jurisdiction" defaultValue={review?.jurisdiction ?? ''}/>
                                    <Field label="Use-tax review reason" name="reason" defaultValue={review?.accrue ? review.reason : ''}/>
                                </Form>
                                {review?.accrue && <Form key={'clear-' + review.version} label="Clear use-tax flag"
                                    initial={{ ...input, accrue: false }} onSubmit={b => mutate('invoice-use-tax-review', b)}>
                                    <Field label="Reason for clearing flag" name="reason"/>
                                </Form>}
                            </Details>}
                        </section>;
                    })}
                </section>;
            })}
        </Details>
    </section>;
}

export function Payables({ data, mutate, openOrder }: { data: D; mutate: (op: string, b: D) => Promise<any>; openOrder: (id: string, button: HTMLButtonElement) => void }) {
    const cash = data.cashRequirements;
    const useTax = <UseTaxReview data={data} mutate={mutate}/>;
    if (!cash) return useTax;
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
    return <>{useTax}<section className="panel"><h3>Payment terms and cash requirements</h3>
        <p>Cash planning includes AP approvals and automatic PO matches. No payment is scheduled or sent. Weeks start Monday; currencies stay separate. Expected PO liability includes received but unbilled goods, excludes canceled and closed balances, and subtracts approved bills once. Forecast dates default to the PO need date.</p>
        {data.invoice.some((i:D)=>i.maySetTerms||i.mayApprove)&&<Details label="Record bill terms and cash-planning approval">{data.invoice.filter((i: D) => (!i.imported||i.sourceConfirmation==='confirmed')&&(i.maySetTerms||i.mayApprove)).map((i: D) => {
            const p = data.payable.find((p: D) => p.invoice === i.id), o = data.order.find((o: D) => o.id === i.order);
            const riskHold = i.disputed || openInvoiceFlags(i).length > 0;
            const priceReview = data.discrepancies.some((row: D) => row.invoiceId === i.id && row.priceMismatch && !row.priceAccepted);
            const matchHold = p?.approvedAt && i.receiptMatch !== 'Ready for matching' ? i.receiptMatch : null;
            return <section className="invoice" key={i.id}><h4>{i.reference} · {o.number} · {money(i.totalMinor, i.currency)}</h4>
                {i.bankPaymentHold && <p role="status">{i.bankPaymentHold}</p>}
                {riskHold && <p role="alert">Cash-planning hold: resolve the invoice dispute and risk flags in the source PO.</p>}{p?.approvedAt ? <p>{riskHold || matchHold ? 'Historical approval held' : p.automaticMatch ? 'Automatically matched and approved for cash planning' : 'Approved for cash planning'} · {p.term} · Due {p.dueDate}{matchHold && <> · {matchHold}</>}</p> : <>{i.maySetTerms&&<Form label="Save bill terms" initial={{ invoice: i.id, version: p?.version ?? 0 }} onSubmit={b => mutate('payable-terms', b)}>
                    <Field label="Invoice date" name="invoiceDate" type="date" defaultValue={p?.invoiceDate ?? i.invoiceDate ?? ''}/><Field label="Payment term" name="term" options={paymentTerms.map(value => ({ value, label: value }))} defaultValue={p?.term ?? ''}/><Field label="Terms evidence" name="reason" defaultValue={p?.reason ?? ''}/>
                </Form>}{p && <><p>Due {p.dueDate}{p.discountDate && <> · 2% discount through {p.discountDate}</>}</p>{i.mayApprove&&(priceReview ? <p>Review the price variance in the invoice exception work queue.</p> : <Form label="Approve for cash planning" initial={{ invoice: i.id, version: p.version }} onSubmit={b => mutate('approve-payable', b)}><Field label="Cash-planning approval reason" name="reason"/></Form>)}</>}
                {i.mayRecheckMatch && !riskHold && i.receiptMatch === 'Ready for matching' &&
                    <Form label="Recheck automatic match" onSubmit={() => mutate('invoice-match-evaluate', { invoice: i.id, reading: i.confirmedReading })}>{null}</Form>}</>}
            </section>;
        })}</Details>}
        <h4>Bills due by week</h4>
        <Table heads={['Invoice', 'PO', 'Week', 'Due', 'Amount', 'Discount']} figures={['Amount']}>{cash.bills.map((p: D) => <tr key={p.id}><td>{p.reference}</td><td>{p.order ? <button onClick={e => openOrder(p.order, e.currentTarget)}>{p.number}</button> : 'Non-PO'}</td><td>{p.week}</td><td>{p.dueDate}</td><td className="figure">{money(p.amountMinor, p.currency)}</td><td>{p.discountDate ? <>{money(p.discountMinor, p.currency)} through {p.discountDate} · {today <= p.discountDate ? 'Deadline not passed' : 'Expired'}</> : 'None'}</td></tr>)}</Table>
        <h4>Cash requirements by week</h4>
        <Table heads={['Week', 'Currency', 'Approved bills', 'Expected PO liability', 'Total']} figures={['Approved bills', 'Expected PO liability', 'Total']}>{cash.weeks.map((w: D) => <tr key={w.week + w.currency}><td>{w.week}</td><td>{w.currency}</td><td className="figure">{money(w.billsMinor, w.currency)}</td><td className="figure">{money(w.commitmentsMinor, w.currency)}</td><td className="figure">{money(w.totalMinor, w.currency)}</td></tr>)}</Table>
        <Details label="Expected invoices and source POs"><Table heads={['PO', 'Expected invoice', 'Basis', 'Remaining liability']} figures={['Remaining liability']}>{cash.commitments.map((o: D) => <tr key={o.order}><td><button onClick={e => openOrder(o.order, e.currentTarget)}>{o.number}</button></td><td>{o.expectedDate}</td><td>{o.basis}</td><td className="figure">{money(o.amountMinor, o.currency)}</td></tr>)}</Table>
            {data.order.some((o:D)=>o.maySetCashExpectation)&&<Form label="Save expected invoice date" onSubmit={b => mutate('cash-expectation', { ...b, version: data.cashExpectation.find((e: D) => e.order === b.order)?.version ?? 0 })}><Field label="Forecast PO" name="order" options={data.order.filter((o: D) => o.maySetCashExpectation&&(o.issuedAt||o.adoption) && ['issued', 'adopted', 'amendment-pending'].includes(o.status)).map((o: D) => ({ value: o.id, label: o.number }))}/><Field label="Expected invoice date" name="expectedDate" type="date"/><Field label="Forecast reason" name="reason"/></Form>}
        </Details>
    </section></>;
}
