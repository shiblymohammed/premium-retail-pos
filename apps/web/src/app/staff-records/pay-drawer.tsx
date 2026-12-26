import {useEffect,useRef,useState} from 'react';
import {AttendanceOverview,EmployeeHeader} from '../attendance/manage/employee-overview';
import {MoreRows} from './more-rows';
import {CalendarDays,Wallet,Clock3} from 'lucide-react';
import {money,staffRequest,type PayrollRow} from './records-api';
import {payDate,periodLabel} from './pay-summary';
import type {Loan} from './page';
import a from '../attendance/manage/oversight.module.css';
import s from './records.module.css';

export type Choice={day:string;basis:string;choice:'ACTUAL'|'STANDARD'|'CUSTOM';minutes?:number;reason?:string};
type Day={day:string;actual:number;eligible:number;target:number;short:boolean;basis:string;credit:number;unpaidMinutes:number;status:string;scheduled:boolean;breaks:number;incomplete:boolean;punches:{type:string;time:string}[]};
type Review={daily:Day[];timezone:string};
export const duration=(m:number)=>Math.floor(m/60)+'h'+(m%60?' '+m%60+'m':'');
type Props={location:string;employee:string;path:string;from:string;to:string;currency:string;loans:Loan[];records:PayrollRow[];
  initial:'overview'|'hours'|'loans';choices:Choice[];onApply:(v:Choice[])=>void;close:()=>void;fixed:boolean};

export function PayDrawer({location,employee,path,from,to,currency,loans,records,initial,choices,onApply,close,fixed}:Props){
  const dialog=useRef<HTMLDialogElement>(null);
  const [tab,setTab]=useState(initial);
  const [review,setReview]=useState<Review>();
  const [error,setError]=useState('');
  const [custom,setCustom]=useState<Record<string,string>>({});
  const [edits,setEdits]=useState(choices);
  useEffect(()=>{
    const el=dialog.current!;
    el.showModal();
    return ()=>el.close();
  },[]);
  useEffect(()=>{
    if(tab!=='hours'||review)return;
    const c=new AbortController();
    setError('');
    staffRequest<Review>(path+'hours',c.signal,{from,to}).then(data=>{
      if(c.signal.aborted)return;
      setReview(data);
      setEdits(current=>current.filter(e=>data.daily.some(d=>d.day===e.day&&d.basis===e.basis)));
    }).catch(e=>{if(!c.signal.aborted)setError(e.message)});
    return ()=>c.abort();
  },[path,from,to,tab,review]);
  function update(day:string,edit?:Choice){
    setEdits(prev=>[...prev.filter(e=>e.day!==day),...(edit?[edit]:[])]);
  }
  const sum=(m:number[])=>duration(m.reduce((v,n)=>v+n,0));
  const fmt=(v:string|number)=>money(v,currency);
  const days=review?.daily??[];
  const pending=days.filter(d=>d.short&&!edits.some(e=>e.day===d.day)).length;
  const clock=(v:string)=>new Date(v).toLocaleTimeString('en-GB',{timeZone:review?.timezone,hour:'2-digit',minute:'2-digit'});
  const [name,code]=employee.split(' · ');
  const [visited,setVisited]=useState(initial==='overview');
  return <dialog ref={dialog} className={s.side+' '+a.drawerTokens} aria-label={'Payroll · '+employee} onCancel={close}>
    <EmployeeHeader name={name} subtitle={[code,tab==='hours'?periodLabel(from+' – '+to):tab==='loans'?'All loans and advances':'Employee · '+location].join(' · ')} close={close}/>
    <div className={s.switcher} role="group" aria-label="Payroll sections">
      <button aria-pressed={tab==='overview'} onClick={()=>{setVisited(true);setTab('overview')}}><Clock3 size={16}/>Attendance overview</button>
      <button aria-pressed={tab==='hours'} onClick={()=>setTab('hours')}><CalendarDays size={16}/>Payroll review</button>
      <button aria-pressed={tab==='loans'} onClick={()=>setTab('loans')}><Wallet size={16}/>Loan history</button>
    </div>
    {visited&&<div hidden={tab!=='overview'} className={s.pane}><AttendanceOverview route={'/staff-records'+path+'overview?'+new URLSearchParams({from,to})}/></div>}
    {tab==='hours'&&<form className={s.reviewForm} onSubmit={e=>{e.preventDefault();onApply(edits)}}>
      <div className={a.drawerBody}>
        {error?<p role="alert">{error}</p>:!review?<p>Loading attendance…</p>:<>
          <div className={s.actionBar}><strong>{sum(days.map(d=>d.actual))} worked</strong><span>{sum(days.map(d=>d.breaks))} breaks</span><span>{sum(days.map(d=>d.credit))} paid leave</span></div>
          <p>{fixed?'Fixed pay stays unchanged unless you adjust basic pay. ':''}Changes apply only to payroll. Clock records stay unchanged.</p>
          {days.map(d=>{
            const edit=edits.find(e=>e.day===d.day);
            const pick=(choice:Choice['choice'])=>{
              if(edit?.choice===choice)return;
              setCustom(prev=>({...prev,[d.day]:''}));
              update(d.day,{day:d.day,basis:d.basis,choice});
            };
            return <section key={d.day} className={s.shift} data-alert={d.short&&!edit}>
              <div className={s.top}><strong>{payDate(d.day)}</strong>
                <span className={s.badge} data-status={d.short&&!edit||d.incomplete?'PENDING':''}>
                  {d.incomplete?'Missing clock-out':d.short&&!edit?'Short shift':d.punches.length?duration(d.actual)+' worked':d.status?'Leave':d.scheduled?'Missed shift':'Off duty'}
                </span></div>
              {d.punches.length>0&&<p><Clock3 size={14}/> {d.punches.map(p=>p.type+' '+clock(p.time)).join(' · ')} · Breaks {duration(d.breaks)}</p>}
              {d.status&&<p>{d.status==='PENDING'?'Leave pending':d.status==='PAID'?'Paid leave credited · '+duration(d.credit):'Unpaid leave · '+duration(d.unpaidMinutes)}</p>}
              {!d.incomplete&&d.status!=='PENDING'&&<>
                <div className={s.switcher}>
                  {d.short&&<>
                    <button type="button" aria-pressed={edit?.choice==='ACTUAL'} onClick={()=>pick('ACTUAL')}>Use {duration(d.eligible)}{d.credit?' incl. leave':''}</button>
                    <button type="button" aria-pressed={edit?.choice==='STANDARD'} onClick={()=>pick('STANDARD')}>Use {duration(d.target)} standard</button>
                  </>}
                  <button type="button" aria-pressed={edit?.choice==='CUSTOM'} onClick={()=>pick('CUSTOM')}>Correct hours</button>
                  {edit&&<button type="button" onClick={()=>update(d.day)}>Reset</button>}
                </div>
                {edit?.choice==='CUSTOM'&&<div className={s.filters}>
                  <label>Payable hours including leave<input type="number" min="0" max="24" step="0.01" required placeholder="e.g. 6.5" value={custom[d.day]??(edit.minutes==null?'':(edit.minutes/60).toFixed(2))} onChange={e=>{
                    const value=e.target.value;
                    setCustom(prev=>({...prev,[d.day]:value}));
                    update(d.day,{...edit,minutes:value===''?undefined:Math.round(Number(value)*60)});
                  }}/>{duration(edit.minutes??0)}</label>
                  <label>Reason<input required pattern=".*\S.*" maxLength={300} value={edit.reason??''} onChange={e=>update(d.day,{...edit,reason:e.target.value})}/></label>
                </div>}
              </>}
            </section>
          })}
        </>}
      </div>
      <div className={s.drawerFoot}><span>{pending?pending+' short shift(s) to review':'Save the draft to recalculate pay.'}</span><button disabled={!review} className="admin-primary">Apply hours</button></div>
    </form>}<div hidden={tab!=='loans'} className={s.pane}><div className={a.drawerBody}>
      {!loans.length&&<p>No loans or advances recorded.</p>}
      <MoreRows items={loans} label="loans">{l=>{
        const additions=records.filter(row=>row.attendanceBasis?.addedLoan===l.id);
        const original=(Math.round(+l.amount*100)-additions.reduce((v,r)=>v+Math.round(Number(r.attendanceBasis?.overpayment)*100),0))/100;
        return <section className={s.shift} key={l.id}>
          <div className={s.top}><strong>{l.kind==='LOAN'?'Loan':'Advance'} · {l.terms}</strong><span className={s.badge}>{fmt(l.outstanding)} left</span></div>
          <p>{payDate(l.issueDate)} · Issued {fmt(original)} · {l.monthlyInstallment?fmt(l.monthlyInstallment)+' '+l.frequency.toLowerCase():'Manual recovery'}</p>
          <progress className={s.progress} max={Number(l.amount)} value={Math.max(0,+l.amount-Number(l.outstanding))} aria-label="Repaid"/>
          {additions.map(r=><div key={r.id} className={s.actionBar}><span>{periodLabel(r.period)} · Overpayment</span><b>+ {fmt(r.attendanceBasis!.overpayment)}</b></div>)}
          <h3>Repayment history</h3>
          {!l.repayments.length&&<p>No repayments yet.</p>}
          <MoreRows items={l.repayments} label="repayments">{r=><div className={s.actionBar} key={r.id}><div>{r.payrollPeriod?periodLabel(r.payrollPeriod):payDate(r.paymentDate)}
            <small>{r.isPayrollDeduction?'Payroll deduction':'Direct repayment'} {r.paymentReference}</small></div>
            <b>{r.status==='CONFIRMED'?'− ':'Pending · '}{fmt(r.amount)}</b></div>}</MoreRows>
        </section>
      }}</MoreRows>
    </div></div>
  </dialog>
}
