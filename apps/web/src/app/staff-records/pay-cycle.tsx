import {useState,useEffect} from 'react';
import {CalendarDays, Wallet, Landmark, Settings2, History, ChevronDown, LockKeyhole, CircleAlert, BadgeCheck, Calculator} from 'lucide-react';
import {AdminModal} from '@/components/admin/admin-modal';
import {Lines, PaySummary, RecordSummary, periodLabel} from './pay-summary';
import {Feedback} from '@/components/ui/feedback';
import {money,staffRequest,type PayrollRow} from './records-api';
import s from './records.module.css';

type Settings={mode:string;rate:string;week:string;hours:string;priority:string};
const empty={choices:[] as Choice[],from:'',to:'',account:'0',reference:'',bankDate:'',insufficient:'ASK',customDeduction:'',editReason:'',bonus:'0',allowances:'0',note:'',override:''};
type Draft={input:typeof empty;revision:string;result:{capacity?:string;gross:string;earnings:string;base:string;recovery:string;net:string;hours:string;minutes:number;worked:number;scheduledDates:string[];absences:string[];paid:string[];unpaid:string[];issues:string[];due:string;allocations:{id:string;label:string;amount:string;balance:string}[]}};
type Data={settings:Settings;draft?:Draft;today:string};
import type {Loan} from './page';
import {MoreRows} from './more-rows';
import {PayrollHistory} from './payroll-history';
import {PayDrawer,type Choice} from './pay-drawer';
const add=(d:string,n:number)=>new Date(Date.parse(d)+86400000*n).toISOString().slice(0,10);
function lastWeek(today:string,start:string){
  const to=add(today,-1-(new Date(today).getUTCDay()-Number(start)+7)%7);
  return {from:add(to,-6),to};
}
export function PayCycle({location,employee,id,currency,admin,manage,records,loans,reload}:{location:string;employee:string;id:string;currency:string;admin:boolean;manage:boolean;records:PayrollRow[];loans:Loan[];reload:()=>void}){
  const [data,setData]=useState<Data>();
  const [config,setConfig]=useState<Settings>();
  const [form,setForm]=useState(empty);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [message,setMessage]=useState('');
  const [confirm,setConfirm]=useState(false);
  const [target,setTarget]=useState('');
  const [editing,setEditing]=useState(false);
  const [custom,setCustom]=useState(false);
  const [editPay,setEditPay]=useState(false);
  const [dirty,setDirty]=useState(false);
  const [panel,setPanel]=useState<'overview'|'hours'|'loans'>();
  const path='/'+id+'/';
  const fmt=(n:string|number)=>money(n,currency);
  useEffect(()=>{
    if(!manage)return;
    const controller=new AbortController();
    staffRequest<Data>(path+'cycle',controller.signal).then(d=>{
      if(controller.signal.aborted)return;
      setData(d);setConfig(d.settings);setEditing(!Number(d.settings.rate)&&!d.draft);
      const initial={...empty,...lastWeek(d.today,d.settings.week),...d.draft?.input};
      setForm(d.settings.mode==='HOURLY'?{...initial,override:'',note:''}:initial);
      if(d.settings.mode==='HOURLY'&&initial.override)setDirty(true);
    }).catch(e=>{if(!controller.signal.aborted)setError(e.message)});
    return ()=>controller.abort();
  },[path,manage]);
  const draft=data?.draft;
  const r=draft?.result;
  const negative=!!r&&Number(r.net)<0;
  const active=loans.filter(l=>l.status==='ACTIVE'&&l.kind==='LOAN');
  function change(fields:Partial<typeof empty>){setDirty(true);setForm({...form,...fields,...(('from' in fields||'to' in fields)&&{choices:[],insufficient:'ASK',customDeduction:'',editReason:'',override:'',note:''})});setMessage('')}
  async function run(action:string,body:object){
    if(busy)return;
    setBusy(true);setMessage('');setError('');setConfirm(false);
    try{
      const result=await staffRequest<Draft>(path+action,undefined,body);
      if(action==='settings'&&config&&data){
        setData({...data,settings:config});setEditing(false);setDirty(true);
        setForm({...form,choices:[],...(!draft&&lastWeek(data.today,config.week)),...(config.mode==='HOURLY'&&{override:'',note:''})});
        setMessage('Pay settings saved. Review the dates before saving the draft.');
      }else if(action==='draft'&&data){
        setData({...data,draft:result});setForm({...empty,...result.input,customDeduction:result.input.customDeduction??''});setEditPay(false);setCustom(false);setDirty(false);setMessage('Draft saved. Loan balances are unchanged.');
        setTarget(active.length===1?active[0].id:'');
      }else reload();
    }catch(e){setError((e as Error).message)}finally{setBusy(false)}
  }
  const capacity=Number(r?.capacity??Math.max(0,Number(r?.gross??0)-(data?.settings.priority==='BANK'?+form.account:0)));
  const short=!!r&&+r.due>capacity;
  const attendanceIssues=r?.issues.filter(v=>!v.startsWith('Choose partial'))??[];
  function save(values:typeof empty){
    void run('draft',{...values,customDeduction:values.insufficient==='CUSTOM'?values.customDeduction:undefined,
      ...(!+values.account&&{bankDate:'',reference:''}),revision:draft?.revision});
  }
  const balance=Number(active.find(l=>l.id===target)?.outstanding??0);
  const deduction=Number(r?.allocations.find(l=>l.id===target)?.amount??0);
  return <>
    {panel&&<PayDrawer location={location} initial={panel} employee={employee} path={path} from={form.from} to={form.to}
      currency={currency} loans={loans} records={records} fixed={data?.settings.mode==='FIXED'}
      choices={form.choices??[]} onApply={choices=>{change({choices});setPanel(undefined);setMessage('Hours applied. Save the draft to calculate pay.')}} close={()=>setPanel(undefined)}/>}
    {data&&config&&<section className={s.panel}>
      <div className={s.top}><div><h2 className={s.heading}><Wallet/>Payroll</h2><p className={s.muted}>{fmt(data.settings.rate)} {data.settings.mode==='HOURLY'?'per hour':'per week'} · {data.settings.priority==='BANK'?'Account Pay':'Loan'} first</p></div>
      <div className={s.tabs}>
      <button className="admin-secondary" disabled={busy} onClick={()=>setPanel('overview')}><CalendarDays size={16}/>Attendance</button>
      <button className="admin-secondary" onClick={()=>setPanel('loans')}><History size={16}/>Loan history</button>
      <button className="admin-secondary" onClick={()=>{setConfig(data.settings);setEditing(!editing)}}><Settings2 size={16}/>{editing?'Cancel':'Pay settings'}</button></div></div>
      {editing?<form className={s.filters} onSubmit={e=>{e.preventDefault();void run('settings',config)}}>
        <label>Salary type<select value={config.mode} onChange={e=>setConfig({...config,mode:e.target.value,rate:''})}><option value="HOURLY">Hourly</option><option value="FIXED">Fixed weekly</option></select></label>
        <label>{config.mode==='FIXED'?'Weekly pay':'Hourly rate'} ({currency})<input required type="number" min="0.01" step=".01" value={config.rate} onChange={e=>setConfig({...config,rate:e.target.value})}/></label>
        <label>Week starts<select value={config.week} onChange={e=>setConfig({...config,week:e.target.value})}>{['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'].map((d,i)=><option key={d} value={i}>{d}</option>)}</select></label>
        <label>Standard hours per day<input type="number" min=".01" max="24" required step=".01" value={config.hours} onChange={e=>setConfig({...config,hours:e.target.value})}/></label>
        {admin&&<label>Payment priority<select value={config.priority} onChange={e=>setConfig({...config,priority:e.target.value})}><option value="BANK">Account Pay first</option><option value="LOAN">Loan first</option></select></label>}
        <button className="admin-primary" disabled={busy}>Save pay settings</button>
      </form>:<>
      {(!r||dirty||editPay)&&<form className={s.editor} onSubmit={e=>{e.preventDefault();save(form)}}>
        {editPay&&<div className={s.top}><h3 className={s.heading}>Edit payroll</h3>
          <button type="button" className="admin-secondary" onClick={()=>{setForm({...empty,...draft!.input});setDirty(false);setEditPay(false);setError('')}}>Cancel edits</button></div>}
        <div className={s.top}><h3 className={s.heading}><CalendarDays/>Pay period</h3>
          <div className={s.tabs}><button type="button" className="admin-secondary" onClick={()=>change(lastWeek(data.today,config.week))}>Last full week</button>
          <button type="button" className="admin-secondary" onClick={()=>{const to=add(data.today.slice(0,7)+'-01',-1);change({from:to.slice(0,7)+'-01',to})}}>Last month</button></div></div>
        <div className={s.filters}>
          {(['from','to'] as const).map(k=><label key={k}>{k==='from'?'From':'To'}<input type="date" required max={add(data.today,-1)} value={form[k]} onChange={e=>change({[k]:e.target.value})}/></label>)}
        </div>
        <h3 className={s.heading}><Landmark/>Earnings & bank payment · {currency}</h3>
        <div className={s.filters}>
          {(['allowances','bonus','account'] as const).map(k=><label key={k}>{k==='account'?'Account Pay · already sent':k==='bonus'?'Bonus':'Allowances'}<input required type="number" min="0" step=".01" value={form[k]} onChange={e=>change({[k]:e.target.value})}/></label>)}
          {Number(form.account)>0&&<><label>Bank date<input required type="date" max={data.today} value={form.bankDate} onChange={e=>change({bankDate:e.target.value})}/></label>
          <label>Bank reference<input required value={form.reference} onChange={e=>change({reference:e.target.value})}/></label></>}
        </div>
        {config.mode==='FIXED'&&<details open={!!form.override}><summary>Adjust basic pay for this period</summary><p className={s.muted}>Weekly pay is prorated by calendar days. Absences and unpaid leave have no automatic penalty.</p>
          <div className={s.filters}><label>Adjusted basic pay<input placeholder="Use weekly rate" type="number" min="0" step=".01" value={form.override} onChange={e=>change({override:e.target.value})}/></label>
          <label>Reason<input required={!!form.override} value={form.note} onChange={e=>change({note:e.target.value})}/></label></div></details>}
        {r&&+r.due>0&&<div className={s.filters}>
          <label>Loan deduction<select value={form.insufficient} onChange={e=>change({insufficient:e.target.value})}>
            <option value="ASK">Scheduled installment</option><option value="SKIP">Skip this period</option>
            <option value="CUSTOM">Custom amount</option>{form.insufficient==='PARTIAL'&&<option value="PARTIAL">Available pay</option>}
          </select></label>
          {form.insufficient==='CUSTOM'&&<label>Custom deduction<input type="number" min=".01" step=".01" required value={form.customDeduction} onChange={e=>change({customDeduction:e.target.value})}/></label>}
          <p className={s.muted}>Up to the scheduled total. Older loans are paid first.</p>
        </div>}
        {(editPay||form.insufficient==='CUSTOM')&&<div className={s.filters}><label>Reason for adjustment<input required pattern=".*\S.*" maxLength={300} value={form.editReason} onChange={e=>change({editReason:e.target.value})}/></label></div>}
        <div className={s.top}><p className={s.muted}>One editable draft per employee · Up to 31 completed days</p><button className="admin-primary" disabled={busy}><Calculator size={16}/>Save draft & calculate</button></div>
      </form>}
      {r&&!dirty&&!editPay&&<>
        <div className={s.top}><h3 className={s.heading}><BadgeCheck/>Payroll review</h3><span className={s.badge}>{periodLabel(form.from+' – '+form.to)}</span>
          <button className="admin-secondary" disabled={busy} onClick={()=>{setCustom(false);setEditPay(true);setForm({...form,editReason:''})}}>Edit payroll</button></div>
        {attendanceIssues.length>0&&<div className={s.actionBar}><strong>Provisional amounts · Resolve before approval</strong><button className="admin-secondary" onClick={()=>setPanel('hours')}>Review attendance</button></div>}
        <PaySummary result={r} currency={currency} account={form.account} bonus={form.bonus} allowances={form.allowances}
          reference={form.bankDate+' · '+form.reference} note={form.note}
          rate={fmt(config.rate)+(config.mode==='FIXED'?' per week':' per hour')}/>
        {r.allocations.map(a=><div className={s.actionBar} key={a.id}><strong>{a.label}</strong>
          <span>Available · {fmt(a.balance)}</span><b>Collect {fmt(a.amount)}</b><span>After deduction · {fmt(+a.balance- +a.amount)}</span></div>)}
        {attendanceIssues.map(v=><Feedback key={v} tone="error">{v}</Feedback>)}
        {negative&&<><p>Overpayment · {fmt(-Number(r.net))}. Only the superadmin can convert this amount.</p>
          {admin&&<label className={s.fields}>Add to<select value={target} onChange={e=>setTarget(e.target.value)}><option value="">New loan · manual recovery</option>{active.map(l=><option key={l.id} value={l.id}>{l.terms} · {fmt(l.outstanding)}</option>)}</select></label>}</>}
        {short&&<Shortfall custom={custom} setCustom={setCustom} key={draft?.revision} form={form} due={+r.due} capacity={capacity} fmt={fmt} busy={busy} save={save}/>}
        <div className={s.actionBar}><span><LockKeyhole size={15}/> Approval locks this pay period.</span>
          <button className="admin-primary" disabled={busy||custom||!!r.issues.length||negative&&!admin} onClick={()=>setConfirm(true)}>Review & approve</button>
        </div>
        {confirm&&<AdminModal isOpen title={negative?'Add the overpayment to a loan?':'Approve payroll?'}
          badgeIcon={negative?<CircleAlert/>:<BadgeCheck/>} subtitle={employee} onClose={()=>setConfirm(false)}
          footer={<>
            <button className="admin-secondary" onClick={()=>setConfirm(false)}>Go back</button>
            <button className="admin-primary" disabled={busy} onClick={()=>void run('approve',{revision:draft?.revision,convert:negative?'YES':'NO',...(negative&&target?{loanId:target}:{})})}>{negative?'Add to loan & approve':'Approve payroll'}</button>
          </>}>
          <div className={s.modalBody}>
            <div className={s.heading}><CalendarDays/>{periodLabel(form.from+' – '+form.to)}</div>
            <Lines values={[[ 'Gross pay',fmt(r.gross)],['Loan repayment',fmt(r.recovery)],['Account Pay',fmt(form.account)],['Cash payable',fmt(Math.max(0,+r.net))]]}/>
            {negative&&<div className={s.warning}><strong>{fmt(-Number(r.net))} will be added to {target?(active.find(l=>l.id===target)?.terms||'the selected loan'):'a new loan'}.</strong></div>}
            {negative&&<Lines values={[[ 'Current balance',fmt(balance)],['Balance after approval',fmt(balance-deduction-Number(r.net))]]}/>}
            <p>Approval updates loan balances and locks this period. Record the {+r.net>0?'cash payment':'settlement'} separately.</p>
          </div>
        </AdminModal>}
      </>}
      </>}
    </section>}
    {message&&<Feedback tone="success">{message}</Feedback>}
    {error&&<Feedback tone="error">{error}</Feedback>}
    {manage&&<PayrollHistory path={path} revision={draft?.revision}/>}
    <section className={s.panel}><h2 className={s.heading}><History/>Payroll history <span className={s.badge}>{records.length}</span></h2>
    {!records.length&&<p>No records yet.</p>}
    <MoreRows items={records} label="pay periods">{row=><details className={s.period} key={row.id} open={!row.paidAt}>
      <summary><CalendarDays size={18}/>{periodLabel(row.period)}
        <span className={s.amount}>{money(row.net,row.currency)}</span>
        <span className={s.badge} data-status={row.paidAt?'PAID':'PENDING'}>{row.paidAt?'Paid':row.attendanceBasis?.approvedAt?'Approved':'Legacy draft'}</span><ChevronDown size={18}/></summary>
      <div className={s.detail}><RecordSummary row={row}/>
        {!!row.attendanceBasis?.input?.choices?.length&&<details><summary>Hour decisions</summary>
          {row.attendanceBasis.input.choices.map(c=><p key={c.day}>{c.day} · {c.choice==='CUSTOM'?c.minutes+' minutes · '+c.reason:c.choice==='STANDARD'?'Standard hours':'Recorded hours'}</p>)}
        </details>}
      </div>
      {!row.paidAt&&manage&&<form className={s.actionBar} onSubmit={e=>{e.preventDefault();void run('payroll/'+row.id+'/pay',{reference:new FormData(e.currentTarget).get('ref'),expectedRevision:row.attendanceBasis?.revision??null})}}>
        <strong>{+row.net?money(row.net,row.currency)+' cash due':'No cash due'}</strong><label>Payment reference<input name="ref" required maxLength={120}/></label><button disabled={busy} className="admin-primary">{+row.net?'Mark cash paid':'Confirm settlement'}</button>
      </form>}
    </details>}</MoreRows></section>
  </>;
}

function Shortfall({form,due,capacity,fmt,busy,save,custom,setCustom}:{
  form:typeof empty;due:number;capacity:number;fmt:(n:number)=>string;busy:boolean;
  save:(input:typeof empty)=>void;custom:boolean;setCustom:(v:boolean)=>void;
}){
  const [value,setValue]=useState('');
  const [reason,setReason]=useState('');
  return <section className={s.shortfall}>
    <h3 className={s.heading}><CircleAlert size={19}/>Insufficient pay for the full installment</h3>
    <Lines values={[[ 'Scheduled',fmt(due)],['Available for loans',fmt(capacity)],['Shortfall',fmt(due-capacity)]]}/>
    <p role="status">{custom?'Enter the amount to collect and apply it before approval.':form.insufficient==='ASK'?'Choose a deduction before approval.':
      form.insufficient==='SKIP'?'Skipped for this period.':form.insufficient==='PARTIAL'?'Collecting available pay.':'Custom deduction saved.'}</p>
    <div className={s.switcher}>
      {capacity>0&&<button disabled={busy} aria-pressed={!custom&&form.insufficient==='PARTIAL'} onClick={()=>save({...form,insufficient:'PARTIAL',editReason:'Collect available pay'})}>Deduct {fmt(capacity)}</button>}
      <button disabled={busy} aria-pressed={!custom&&form.insufficient==='SKIP'} onClick={()=>save({...form,insufficient:'SKIP',editReason:'Skip installment for this period'})}>Skip deduction</button>
      {capacity>0&&<button disabled={busy} aria-pressed={custom||form.insufficient==='CUSTOM'} onClick={()=>setCustom(!custom)}>{custom?'Cancel custom amount':'Custom amount'}</button>}
    </div>
    {custom&&<form className={s.filters} onSubmit={e=>{e.preventDefault();save({...form,insufficient:'CUSTOM',customDeduction:value,editReason:reason})}}>
      <label>Custom deduction<input type="number" min="0.01" max={capacity} step=".01" required value={value} onChange={e=>setValue(e.target.value)}/></label>
      <label>Reason for adjustment<input required pattern=".*\S.*" maxLength={300} value={reason} onChange={e=>setReason(e.target.value)}/></label>
      <button disabled={busy} className="admin-primary">Apply deduction</button>
    </form>}
  </section>
}
