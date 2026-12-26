import {useEffect,useState} from 'react';
import {History,ChevronDown} from 'lucide-react';
import {money,staffRequest} from './records-api';
import {periodLabel,Lines} from './pay-summary';
import {MoreRows} from './more-rows';
import s from './records.module.css';

type Snapshot={period:string;currency:string;decision:string;hours:string;reference:string;bankDate:string;
  basic:string;bonus:string;allowances:string;account:string;deduction:string;gross:string;net:string;
  allocations:{id:string;label:string;amount:string}[];choices?:{day:string;choice:string;minutes?:number;reason?:string}[]};
type Entry={id:string;action:string;actor:{email:string};createdAt:string;reason?:string;before:Snapshot|null;after:Snapshot};
const labels={basic:'Basic pay',bonus:'Bonus',allowances:'Allowances',gross:'Gross pay',account:'Account Pay',deduction:'Loan deductions',net:'Net after bank payment'};
const decisions:Record<string,string>={CUSTOM:'Custom',SKIP:'Skipped',ASK:'Scheduled',PARTIAL:'Available pay'};
function Change({entry:e}:{entry:Entry}){
  const {before:b,after:a}=e;
  const values=Object.entries(labels).map(([key,label]):[string,string]=>{
    const k=key as keyof typeof labels;
    const current=money(a[k],a.currency);
    return [label,b&&+b[k]!==+a[k]?money(b[k],b.currency)+' → '+current:current];
  });
  const previous=b?.period!==a.period?b?.period:undefined;
  return <details className={s.period}>
    <summary><span className={s.badge}>{e.action==='CREATE'?'Created':e.action==='APPROVE'?'Approved':'Edited'}</span>
      {periodLabel(a.period)}<span className={s.amount}>{new Date(e.createdAt).toLocaleString()}</span><ChevronDown size={16}/></summary>
    <div className={s.sheet}>
      <strong>{e.actor.email}</strong>
      {previous&&<p>Previous period · {periodLabel(previous)}</p>}
      {e.reason&&<p>{e.reason}</p>}
      <Lines values={[[ 'Payable hours',b&&b.hours!==a.hours?b.hours+' → '+a.hours:a.hours],...values]}/>
      <p>Loan deduction · {decisions[a.decision]}</p>
      {a.allocations.map(l=><p key={l.id}>{l.label||'Loan'} · {money(l.amount,a.currency)}</p>)}
      {a.reference&&<p>Bank payment · {a.bankDate} · {a.reference}</p>}
      {a.choices?.map(c=><p key={c.day}>{c.day} · {c.choice==='CUSTOM'?c.minutes+' minutes · '+c.reason:c.choice==='STANDARD'?'Standard hours':'Recorded hours'}</p>)}
    </div>
  </details>
}
export function PayrollHistory({path,revision}:{path:string;revision?:string}){
  const [open,setOpen]=useState(false);
  const [rows,setRows]=useState<Entry[]>();
  const [error,setError]=useState('');
  useEffect(()=>{
    if(!open)return;
    const c=new AbortController();
    setRows(undefined);setError('');
    staffRequest<Entry[]>(path+'payroll-history',c.signal)
      .then(data=>{if(!c.signal.aborted)setRows(data)})
      .catch(e=>{if(!c.signal.aborted)setError(e.message)});
    return ()=>c.abort();
  },[path,revision,open]);
  return <details className={s.panel} onToggle={e=>setOpen(e.currentTarget.open)}>
    <summary className={s.heading}><History size={18}/>Payroll audit history<ChevronDown size={16}/></summary>
    {error?<p role="alert">{error}</p>:!rows?<p>Loading history…</p>:!rows.length?<p>No payroll changes recorded yet.</p>:
    <MoreRows items={rows} label="changes">{entry=><Change key={entry.id} entry={entry}/>}</MoreRows>}
  </details>
}
