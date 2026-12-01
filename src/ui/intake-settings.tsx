import { ReviewConfiguration } from './request-reviews';
import { useState } from 'react';
import { activeChoices } from '../purse/custom-fields';
import { intakeDefaultSources, splitBalanceText, splitCalculation, splitMethod, type IntakeDefaultSource, type IntakeFieldDefault, type SplitMethod } from '../purse/intake-fields';
import { moneyInput } from '../purse/money';
import { extended, qty, quantity } from '../purse/types';
import { amountText, Form, Field, money, type D } from './shared';

const sourceNames = { department: 'Department', supplier: 'Supplier', catalogue: 'Catalogue item' };
type DefaultOptions = Record<IntakeDefaultSource, {value:string;label:string}[]>;
function FieldDefaults({field,choices,change}:{field:D;choices:DefaultOptions;change:(value:IntakeFieldDefault[])=>void}) {
    const rules: IntakeFieldDefault[] = field.defaults ?? [];
    const edit = (index:number, update:Partial<IntakeFieldDefault>) => change(rules.map((rule,i) => i===index ? {...rule,...update} : rule));
    const valueOptions = field.type==='boolean' ? ['Yes','No'] : field.type==='choice' ? activeChoices(field) : undefined;
    return <details className="wide"><summary>Defaults for {field.label || 'this field'}</summary>
        {rules.map((rule,index) => <fieldset key={index}><legend>Default rule</legend>
            <label>Default source<select aria-label="Default source" value={rule.source} onChange={e=>edit(index,{source:e.target.value as IntakeDefaultSource,match:''})}>
                {intakeDefaultSources.map(source=><option key={source} value={source}>{sourceNames[source]}</option>)}
            </select></label>
            <label>{sourceNames[rule.source]}<select aria-label={sourceNames[rule.source]} required value={rule.match} onChange={e=>edit(index,{match:e.target.value})}>
                <option value="">Choose…</option>
                {rule.match&&!choices[rule.source].some(choice=>choice.value===rule.match)&&<option value={rule.match}>Unavailable selection</option>}
                {choices[rule.source].map(choice=><option key={choice.value} value={choice.value}>{choice.label}</option>)}
            </select></label>
            <label>Default value{valueOptions ? <select aria-label="Default value" required value={rule.value} onChange={e=>edit(index,{value:e.target.value})}>
                <option value="">Choose…</option>
                {rule.value&&!valueOptions.includes(rule.value)&&<option value={rule.value} disabled>{rule.value} · unavailable</option>}
                {valueOptions.map(value=><option key={value}>{value}</option>)}
            </select> : <input required value={rule.value} type={field.type==='number'||field.type==='date'?field.type:'text'} step={field.type==='number'?'any':undefined} onChange={e=>edit(index,{value:e.target.value})}/>}</label>
            <button type="button" onClick={()=>change(rules.filter((_,i)=>i!==index))}>Remove default</button>
        </fieldset>)}
        {rules.length<50&&<button type="button" onClick={()=>change([...rules,{source:'department',match:'',value:''}])}>Add default</button>}
    </details>;
}

function Definitions({label,value,change,choices}:{label:string;value:D[];change:(value:D[])=>void;choices?:DefaultOptions}) {
    const edit=(index:number,key:string,next:any)=>change(value.map((field,i)=>i===index?{...field,[key]:next}:field));
    return <fieldset className="wide"><legend>{label}</legend>{value.map((field,index)=><div className="line" key={index}>
        <label>Field key<input required value={field.id} onChange={e=>edit(index,'id',e.target.value)}/></label>
        <label>Label<input required value={field.label} onChange={e=>edit(index,'label',e.target.value)}/></label>
        <label>Answer type<select aria-label="Answer type" value={field.type} onChange={e=>edit(index,'type',e.target.value)}><option value="text">Text</option><option value="choice">Purse list</option><option value="number">Number</option><option value="date">Date</option><option value="boolean">Yes or no</option></select></label>
        {field.type==='choice'&&<><label>Choices, one per line<textarea aria-label="Choices, one per line" required value={(field.options??[]).join('\n')} onChange={e=>edit(index,'options',e.target.value.split('\n'))}/></label><label>Inactive choices, one per line<textarea aria-label="Inactive choices, one per line" value={(field.inactiveOptions??[]).join('\n')} onChange={e=>edit(index,'inactiveOptions',e.target.value.split('\n').filter(Boolean))}/></label></>}
        <label>Required<input type="checkbox" checked={field.required} onChange={e=>edit(index,'required',e.target.checked)}/></label>
        <label>Active<input type="checkbox" checked={field.active!==false} onChange={e=>edit(index,'active',e.target.checked)}/></label>
        <label>Show when<select aria-label="Show when" value={field.when?.field??''} onChange={e=>edit(index,'when',e.target.value?{field:e.target.value,equals:''}:undefined)}><option value="">Always</option>{value.slice(0,index).filter(f=>f.type==='choice').map(f=><option value={f.id} key={f.id}>{f.label}</option>)}</select></label>
        {field.when&&<label>Equals<select aria-label="Equals" required value={field.when.equals} onChange={e=>edit(index,'when',{...field.when,equals:e.target.value})}><option value="">Choose…</option>{value.find(f=>f.id===field.when.field)?.options.map((v:string)=><option key={v}>{v}</option>)}</select></label>}
        <button type="button" onClick={()=>change(value.filter((_,i)=>i!==index))}>Remove field</button>
        {choices&&<FieldDefaults field={field} choices={choices} change={rules=>edit(index,'defaults',rules)}/>}
    </div>)}<button type="button" onClick={()=>change([...value,{id:'',label:'',type:'text',required:false,active:true,options:[]}])}>Add {label.toLowerCase()}</button></fieldset>;
}
const splitLabels = { percentage: 'Percentage', amount: 'Amount', quantity: 'Quantity', equal: 'Equally' };
const shareInputs = { percentage: 'basisPoints', amount: 'amount', quantity: 'quantity' } as const;

export function SplitEditor({ value, change, business, line, currency }: {
    value: D[]; change: (value: D[]) => void; business: D; line?: D; currency?: string;
}) {
    const method = value.length ? splitMethod(value[0]) : 'percentage';
    const formatAmount = (minor: number) => currency ? money(minor, currency) : amountText(minor);
    let amounts: number[] = [], balance = '';
    if (value.length) {
        try {
            const q = line && quantity(line.quantity);
            const total = line && moneyInput(line, 'unitAmount', 'unitMinor', 'Unit price');
            const totals = q !== undefined && total !== undefined ? { q, totalMinor: extended(q, total) } : undefined;
            const split = splitCalculation(value, method, totals, true);
            amounts = split.amounts;
            balance = splitBalanceText(method, split.remaining, formatAmount);
            if (amounts.length && method === 'quantity') {
                balance += ' · ' + splitBalanceText('amount', 0, formatAmount);
            }
            if (amounts.length && method === 'equal') {
                balance = splitBalanceText('amount', 0, formatAmount);
            }
        } catch (error) {
            balance = (error as Error).message;
        }
    }
    const edit = (index: number, part: D) => change(value.map((current, i) => i === index ? part : current));
    const resetShare = ({ costCentre, project, location, glAccount }: D, next: SplitMethod, first = false) => ({
        costCentre, project,
        ...(location === undefined ? {} : { location }),
        ...(glAccount === undefined ? {} : { glAccount }),
        ...(next === 'percentage' ? { basisPoints: first ? 10000 : 0 } : { method: next }),
    });
    const editShare = (index: number, part: D, input: string) => {
        if (method === 'equal') return;
        const key = shareInputs[method];
        edit(index, { ...resetShare(part, method), [key]: method === 'percentage' ? Math.round(Number(input) * 100) : input });
    };
    return <fieldset className="wide"><legend>Cost split</legend>
        {line && value.length > 0 && <label>Split by<select aria-label="Split by" value={method} onChange={e => change(value.map((part, index) => resetShare(part, e.target.value as SplitMethod, index === 0)))}>
            {Object.entries(splitLabels).map(([mode, label]) => <option key={mode} value={mode}>{label}</option>)}
        </select></label>}
        {value.map((part, index) => <div className="line" key={index}>
            {['costCentre', 'project'].map(key => <label key={key}>{key === 'costCentre' ? 'Split cost centre' : 'Split project'}
                <select aria-label={key === 'costCentre' ? 'Split cost centre' : 'Split project'} required value={part[key]} onChange={e => edit(index, { ...part, [key]: e.target.value })}>
                    <option value="">Choose…</option>
                    {business[key === 'costCentre' ? 'costCentres' : 'projects'].map((v: string) => <option key={v}>{v}</option>)}
                </select>
            </label>)}
            {method === 'percentage' && <label>Share percent<input type="number" min="0.01" max="100" step="0.01" required value={part.basisPoints ? part.basisPoints / 100 : ''} onChange={e => editShare(index, part, e.target.value)}/></label>}
            {method === 'amount' && <label>Share amount<input inputMode="decimal" required value={part.amount ?? amountText(part.amountMinor)} onChange={e => editShare(index, part, e.target.value)}/></label>}
            {method === 'quantity' && <label>Share quantity<input inputMode="decimal" required value={part.quantity ?? (part.quantityMilli ? qty(part.quantityMilli) : '')} onChange={e => editShare(index, part, e.target.value)}/></label>}
            {amounts.length > 0 && <p>Allocated {formatAmount(amounts[index])}</p>}
            <button type="button" onClick={() => change(value.filter((_, i) => i !== index))}>Remove share</button>
        </div>)}
        {value.length > 0 && <p role="status">{balance}</p>}
        <button type="button" disabled={value.length >= 20} onClick={() => change([...value, resetShare({ costCentre: '', project: '' }, method, value.length === 0)])}>Add split share</button>
    </fieldset>;
}
export function IntakeSettings({data,mutate}:{data:D;mutate:(op:string,b:D)=>Promise<any>}) {
    const [reviews,setReviews]=useState<D[]>([]),[selected,setSelected]=useState<D>({}),[questions,setQuestions]=useState<D[]>([]),[header,setHeader]=useState<D[]>([]),[line,setLine]=useState<D[]>([]),[split,setSplit]=useState<D[]>([]),[serial,setSerial]=useState(0);
    const select=(form:D)=>{setSelected(form);setReviews(form.reviews??[]);setQuestions(form.questions??[]);setHeader(form.headerFields??[]);setLine(form.lineFields??[]);setSplit(form.defaults?.allocations??[]);setSerial(serial+1);};
    if(!data.mayConfigureIntake)return null;
    const business=data.business[0];if(!business)return null;
    const choices: DefaultOptions = {
        department: business.costCentres.map((value:string)=>({value,label:value})),
        supplier: data.supplier.filter((s:D)=>!s.mergedInto&&['active','preferred'].includes(s.status)).map((s:D)=>({value:s.id,label:s.name})),
        catalogue: data.catalogue.filter((item:D)=>item.approved).map((item:D)=>({value:item.id,label:item.description})),
    };
    return <section className="panel" aria-label="Category form configuration"><h2>Category forms</h2><p>Publish a short form with conditional questions, required files and default coding. Existing submitted answers remain on their revision.</p>
        <label>Existing form<select aria-label="Existing form" value={selected.id??''} onChange={e=>select(data.intakeForm.find((f:D)=>f.id===e.target.value)??{})}><option value="">New form</option>{data.intakeForm.map((f:D)=><option key={f.id} value={f.id}>{f.name}</option>)}</select></label>
        <Form key={serial} label="Publish category form" onSubmit={async b=>{const result=await mutate('intake-form',{id:selected.id,version:selected.version,name:b.name,purchaseType:b.purchaseType,active:b.active==='on',consent:b.consent==='on',reviews,questions,headerFields:header,lineFields:line,requiredFiles:b.files.split('\n').map((v:string)=>v.trim()).filter(Boolean),defaults:{category:b.category,location:b.location,costCentre:b.costCentre,project:b.project,currency:b.currency,allocations:split}});select(result);}}>
            <Field label="Form name" name="name" defaultValue={selected.name}/><Field label="Purchase type" name="purchaseType" defaultValue={selected.purchaseType??'goods'} options={['goods','software','services','contractors','equipment'].map(value=>({value,label:value}))}/>
            <Field label="Default category" name="category" defaultValue={selected.defaults?.category}/>
            {Object.entries({currency:'currencies',location:'locations',costCentre:'costCentres',project:'projects'}).map(([key,list])=><Field key={key} label={'Default '+(key==='costCentre'?'cost centre':key)} name={key} defaultValue={selected.defaults?.[key]} required={false} options={business[list].map((value:string)=>({value,label:value}))}/>)}
            <SplitEditor value={split} change={setSplit} business={business}/>
            <ReviewConfiguration value={reviews} change={setReviews} members={data.member??[]}/>
            <Definitions label="Questions" value={questions} change={setQuestions}/><Definitions label="Header fields" value={header} change={setHeader} choices={choices}/><Definitions label="Line fields" value={line} change={setLine} choices={choices}/>
            <Field label="Required filename contains, one per line" name="files" type="textarea" required={false} defaultValue={selected.requiredFiles?.join('\n')}/>
            <label>Active<input type="checkbox" name="active" defaultChecked={selected.active!==false}/></label><label>Publish for requesters<input type="checkbox" name="consent" required/></label>
        </Form>
    </section>;
}
