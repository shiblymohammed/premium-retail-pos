import {useState,useEffect} from 'react';
import {CalendarDays, Wallet, Landmark} from 'lucide-react';
import {ConfirmAction} from '@/components/ui/confirm-action';
import {Feedback} from '@/components/ui/feedback';
import {money,staffRequest,payrollBreakdown,type PayrollRow} from './records-api';
import s from './records.module.css';

type Settings={mode:string;rate:string;week:string;hours:string;priority:string};
const empty={from:'',to:'',account:'0',reference:'',bankDate:'',insufficient:'ASK',bonus:'0',allowances:'0',note:'',override:''};
type Draft={input:typeof empty;revision:string;result:{gross:string;earnings:string;base:string;recovery:string;net:string;hours:string;minutes:number;worked:number;scheduledDates:string[];absences:string[];paid:string[];unpaid:string[];issues:string[];due:string;allocations:{id:string;label:string;amount:string;balance:string}[]}};
type Data={settings:Settings;draft?:Draft;today:string};
type Loan={id:string;kind:string;status:string;terms:string|null;outstanding:string};
const add=(d:string,n:number)=>new Date(Date.parse(d)+86400000*n).toISOString().slice(0,10);
function lastWeek(today:string,start:string){
  const to=add(today,-1-(new Date(today).getUTCDay()-Number(start)+7)%7);
  return {from:add(to,-6),to};
}
export function PayCycle({id,currency,admin,manage,records,loans,reload}:{id:string;currency:string;admin:boolean;manage:boolean;records:PayrollRow[];loans:Loan[];reload:()=>void}){
  const [data,setData]=useState<Data>();
  const [config,setConfig]=useState<Settings>();
  const [form,setForm]=useState(empty);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [message,setMessage]=useState('');
  const [confirm,setConfirm]=useState(false);
  const [target,setTarget]=useState('');
  const [editing,setEditing]=useState(false);
  const [dirty,setDirty]=useState(false);
  const path='/'+id+'/';
  const fmt=(n:string|number)=>money(n,currency);
  useEffect(()=>{
    if(!manage)return;
    const controller=new AbortController();
    staffRequest<Data>(path+'cycle',controller.signal).then(d=>{
      if(controller.signal.aborted)return;
      setData(d);setConfig(d.settings);setEditing(!Number(d.settings.rate)&&!d.draft);
      const initial=d.draft?.input??{...empty,...lastWeek(d.today,d.settings.week)};
      setForm(d.settings.mode==='HOURLY'?{...initial,override:'',note:''}:initial);
      if(d.settings.mode==='HOURLY'&&initial.override)setDirty(true);
    }).catch(e=>{if(!controller.signal.aborted)setError(e.message)});
    return ()=>controller.abort();
  },[path,manage]);
  const draft=data?.draft;
  const r=draft?.result;
  const negative=!!r&&Number(r.net)<0;
  const active=loans.filter(l=>l.status==='ACTIVE'&&l.kind==='LOAN');
  function change(fields:Partial<typeof empty>){setDirty(true);setForm({...form,...fields});setMessage('')}
  async function run(action:string,body:object){
    if(busy)return;
    setBusy(true);setMessage('');setError('');setConfirm(false);
    try{
      const result=await staffRequest<Draft>(path+action,undefined,body);
      if(action==='settings'&&config&&data){
        setData({...data,settings:config});setEditing(false);setDirty(true);
        setForm({...form,...(!draft&&lastWeek(data.today,config.week)),...(config.mode==='HOURLY'&&{override:'',note:''})});
        setMessage('Pay settings saved. Review the dates before saving the draft.');
      }else if(action==='draft'&&data){
        setData({...data,draft:result});setForm(result.input??form);setDirty(false);setMessage('Draft saved. Loan balances are unchanged.');
        setTarget(active.length===1?active[0].id:'');
      }else reload();
    }catch(e){setError((e as Error).message)}finally{setBusy(false)}
  }
  return <>
    {data&&config&&<section className={s.panel}>
      <div className={s.top}><div><h2>Payroll</h2><p className={s.muted}>{fmt(data.settings.rate)} {data.settings.mode==='HOURLY'?'per hour':'per week'} · {data.settings.priority==='BANK'?'Account Pay':'Loan'} first</p></div>
      <button className="admin-secondary" onClick={()=>{setConfig(data.settings);setEditing(!editing)}}>{editing?'Cancel':'Pay settings'}</button></div>
      {editing?<form className={s.filters} onSubmit={e=>{e.preventDefault();void run('settings',config)}}>
        <label>Salary type<select value={config.mode} onChange={e=>setConfig({...config,mode:e.target.value,rate:''})}><option value="FIXED">Fixed weekly</option><option value="HOURLY">Hourly</option></select></label>
        <label>{config.mode==='FIXED'?'Weekly pay':'Hourly rate'} ({currency})<input required type="number" min="0.01" step=".01" value={config.rate} onChange={e=>setConfig({...config,rate:e.target.value})}/></label>
        <label>Week starts<select value={config.week} onChange={e=>setConfig({...config,week:e.target.value})}>{['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'].map((d,i)=><option key={d} value={i}>{d}</option>)}</select></label>
        <label>Hours per paid leave day<input type="number" min=".01" max="24" required step=".01" value={config.hours} onChange={e=>setConfig({...config,hours:e.target.value})}/></label>
        <label>Priority · Superadmin<select disabled={!admin} value={config.priority} onChange={e=>setConfig({...config,priority:e.target.value})}><option value="BANK">Account Pay first</option><option value="LOAN">Loan first</option></select></label>
        <button className="admin-primary" disabled={busy}>Save pay settings</button>
      </form>:<>
      <form className={s.panel} onSubmit={e=>{e.preventDefault();void run('draft',{...form,...(!+form.account&&{bankDate:'',reference:''}),revision:draft?.revision})}}>
        <div className={s.top}><strong><CalendarDays size={16}/> Pay period</strong>
          <div className={s.tabs}><button type="button" className="admin-secondary" onClick={()=>change(lastWeek(data.today,config.week))}>Last full week</button>
          <button type="button" className="admin-secondary" onClick={()=>{const to=add(data.today.slice(0,7)+'-01',-1);change({from:to.slice(0,7)+'-01',to})}}>Last month</button></div></div>
        <div className={s.filters}>
          {(['from','to'] as const).map(k=><label key={k}>{k==='from'?'From':'To'}<input type="date" required max={add(data.today,-1)} value={form[k]} onChange={e=>change({[k]:e.target.value})}/></label>)}
          {(['allowances','bonus','account'] as const).map(k=><label key={k}>{k==='account'?'Account Pay · already sent':k==='bonus'?'Bonus':'Allowances'}<input required type="number" min="0" step=".01" value={form[k]} onChange={e=>change({[k]:e.target.value})}/></label>)}
          {Number(form.account)>0&&<><label>Bank date<input required type="date" max={data.today} value={form.bankDate} onChange={e=>change({bankDate:e.target.value})}/></label>
          <label>Bank reference<input required value={form.reference} onChange={e=>change({reference:e.target.value})}/></label></>}
          <label>If pay is insufficient<select value={form.insufficient} onChange={e=>change({insufficient:e.target.value})}><option value="ASK">Ask before approval</option><option value="PARTIAL">Collect available pay</option><option value="SKIP">Skip loan deductions</option></select></label>
        </div>
        {config.mode==='FIXED'&&<details open={!!form.override}><summary>Adjust basic pay for this period</summary><p className={s.muted}>Weekly pay is prorated by calendar days. Absences and unpaid leave have no automatic penalty.</p>
          <div className={s.filters}><label>Adjusted basic pay<input placeholder="Use weekly rate" type="number" min="0" step=".01" value={form.override} onChange={e=>change({override:e.target.value})}/></label>
          <label>Reason<input required={!!form.override} value={form.note} onChange={e=>change({note:e.target.value})}/></label></div></details>}
        <div className={s.top}><p className={s.muted}>One editable draft per employee · Up to 31 completed days</p><button className="admin-primary" disabled={busy}>Save draft & calculate</button></div>
      </form>
      {r&&!dirty&&<>
        <div className={s.tiles}>{[['Gross pay',r.gross,Wallet],['Account Pay',form.account,Landmark],[negative?'Overpayment':'Cash payable',Math.abs(+r.net),Wallet]].map(([label,n,Icon]:any)=><article key={label}><Icon size={18}/>{label}<strong>{fmt(n)}</strong></article>)}</div>
        <dl className={s.facts}>{Object.entries({'Scheduled days':r.scheduledDates.length,'Days worked':r.worked,'Hours worked':(r.minutes/60).toFixed(2),'Payable hours':r.hours,'Paid leave':r.paid.length,'Unpaid leave':r.unpaid.length,'Basic pay':fmt(r.base),'Loan deductions':fmt(r.recovery),'Installments due':fmt(r.due),'Net earnings':fmt(r.earnings)}).map(([k,v])=><div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
        <p>Missed shifts · {r.absences.join(', ')||'None'}</p>
        {r.allocations.map(a=><p key={a.id}>{a.label} · {fmt(a.balance)} available · {fmt(a.amount)} to collect</p>)}
        {r.issues.map(v=><Feedback key={v} tone="error">{v}</Feedback>)}
        {negative&&<><p>Overpayment · {fmt(-Number(r.net))}. Only the superadmin can convert this amount.</p>
          {admin&&<label className={s.fields}>Add to<select value={target} onChange={e=>setTarget(e.target.value)}><option value="">New loan · manual recovery</option>{active.map(l=><option key={l.id} value={l.id}>{l.terms} · {fmt(l.outstanding)}</option>)}</select></label>}</>}
        <button className="admin-primary" disabled={busy||!!r.issues.length||negative&&!admin} onClick={()=>setConfirm(true)}>Review & approve</button>
        {confirm&&<ConfirmAction title={negative?'Add the overpayment to a loan?':'Approve payroll?'} confirmLabel={negative?'Add to loan & approve':'Approve payroll'} onCancel={()=>setConfirm(false)} onConfirm={()=>void run('approve',{revision:draft?.revision,convert:negative?'YES':'NO',...(negative&&target?{loanId:target}:{})})}>
          <p>{form.from} – {form.to} · Loan repayment {fmt(r.recovery)} · Cash payable {fmt(Math.max(0,+r.net))}</p>
          {negative&&<p>Add {fmt(-Number(r.net))} to {active.find(l=>l.id===target)?.terms||'a new loan'}.</p>}
          <p>Approval posts the loan entries and locks this period. Record cash payment separately.</p>
        </ConfirmAction>}
      </>}
      </>}
    </section>}
    {message&&<Feedback tone="success">{message}</Feedback>}
    {error&&<Feedback tone="error">{error}</Feedback>}
    <section className={s.panel}><h2>Payroll history</h2>
    {!records.length&&<p>No records yet.</p>}
    {records.map(row=><details className={s.period} key={row.id} open={!row.paidAt}>
      <summary>{row.period} · {fmt(row.net)} · {row.paidAt?'Paid':row.attendanceBasis?.approvedAt?'Approved':'Legacy draft'}</summary>
      <dl className={s.facts}>{payrollBreakdown(row).map(([k,v])=><div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
      {row.paidAt?<p>Reference · {row.paymentReference}</p>:manage&&<form className={s.fields} onSubmit={e=>{e.preventDefault();void run('payroll/'+row.id+'/pay',{reference:new FormData(e.currentTarget).get('ref'),expectedRevision:row.attendanceBasis?.revision??null})}}>
        <label>Payment reference<input name="ref" required maxLength={120}/></label><button disabled={busy} className="admin-primary">{+row.net?'Mark cash paid':'Confirm settlement'}</button>
      </form>}
    </details>)}</section>
  </>;
}
