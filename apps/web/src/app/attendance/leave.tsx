import {useLiveRefresh} from '@/lib/live-updates';
import {MoreRows} from '../staff-records/more-rows';
import {useEffect,useState} from 'react';
import {payDate} from '../staff-records/pay-summary';
import {CalendarDays,ChevronDown,History,Check,Minus,X,Clock3,MapPin} from 'lucide-react';
import {Feedback} from '@/components/ui/feedback';
import {staffRequest} from '../staff-records/records-api';
import s from '../staff-records/records.module.css';

type Leave={duration?:string;minutes?:number;id:string;day:string;reason:string;status:string;locationId:string;employee:{firstName:string;lastName:string;employeeCode:string;location:{name:string}}};
export function LeavePanel({team=false,locationId,onChange}:{team?:boolean;locationId?:string;onChange?:()=>void}){
  const [duration,setDuration]=useState("FULL");
  const [items,setItems]=useState<Leave[]>([]);
  const [version,refresh]=useState(0);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  useLiveRefresh(['team'],()=>refresh(n=>n+1),busy);
  const [notice,setNotice]=useState('');
  useEffect(()=>{
    const c=new AbortController();
    staffRequest<Leave[]>('/leave/list'+(team?'?team=yes':''),c.signal).then(rows=>{if(!c.signal.aborted)setItems(rows)})
      .catch(e=>{if(!c.signal.aborted)setError(e.message)});
    return ()=>c.abort();
  },[version,team]);
  async function submit(path:string,body:object,form?:HTMLFormElement){
    setError('');setNotice('');setBusy(true);
    try{
      await staffRequest('/leave/'+path,undefined,body);
      form?.reset();setDuration("FULL");refresh(n=>n+1);onChange?.();setNotice(team?'Leave decision recorded.':'Request sent for review.');
    }catch(e){setError((e as Error).message)}finally{setBusy(false)}
  }
  const rows=items.filter(i=>!locationId||i.locationId===locationId);
  const pending=rows.filter(i=>i.status==='PENDING');
  function row(i:Leave){
    const employee=i.employee;
    const label:Record<string,string>={PAID:'Paid leave',UNPAID:'Unpaid leave',REJECTED:'Rejected',PENDING:'Pending'};
    return <article className={s.request} key={i.id}>
      <div className={s.person}>
        <div className={s.avatar}>{team?employee.firstName[0]+employee.lastName[0]:<CalendarDays/>}</div>
        <div><strong>{team?employee.firstName+' '+employee.lastName:payDate(i.day)}</strong>
          {team&&<small><MapPin size={14}/>{employee.location.name} · {employee.employeeCode}</small>}</div>
        <span className={s.badge} data-status={i.status}>{i.status==='PENDING'&&<Clock3 size={14}/>}{label[i.status]}</span>
      </div>
      <div className={s.reason}>{team&&<strong><CalendarDays size={16}/>{payDate(i.day)}</strong>}<b>{i.duration==='HALF'?'Half day':i.duration==='HOURS'?Number(i.minutes)/60+' hours':'Full day'}</b><span>{i.reason}</span></div>
      {team&&i.status==='PENDING'&&<form className={s.decide} onSubmit={e=>{e.preventDefault();void submit(i.id+'/decision',{status:new FormData(e.currentTarget).get('decision')})}}>
        <fieldset disabled={busy}><legend>Decision</legend>
          <div>{(['PAID','UNPAID','REJECTED'] as const).map(status=>{
            const Icon=status==='PAID'?Check:status==='UNPAID'?Minus:X;
            return <label key={status}><input type="radio" name="decision" required value={status}/>
              <Icon size={16}/>{status==='REJECTED'?'Reject':label[status]}</label>
          })}</div>
        </fieldset>
        <button className="admin-primary" disabled={busy}>Confirm decision</button>
      </form>}
    </article>
  }
  return <details className={s.panel+' '+s.leave}>
    <summary><CalendarDays size={18}/>{team?'Leave requests':'My leave'} <span className={s.badge} data-status={pending.length?'PENDING':''}>{pending.length} pending</span><ChevronDown size={18}/></summary>
    {!team&&<form className={s.filters} onSubmit={e=>{e.preventDefault();void submit('request',Object.fromEntries(new FormData(e.currentTarget)),e.currentTarget)}}>
      <label>From<input required type="date" name="from"/></label><label>Through<input required type="date" name="to"/></label>
      <label>Duration per day<select name="duration" value={duration} onChange={e=>setDuration(e.target.value)}>
        <option value="FULL">Full day</option><option value="HALF">Half day</option><option value="HOURS">Hourly</option>
      </select></label>
      {duration==='HOURS'&&<label>Hours per day<input name="hours" type="number" required min="0.01" max="24" step=".01" placeholder="e.g. 2.5"/></label>}
      <label>Reason<input name="reason" required maxLength={300} placeholder="Reason for leave"/></label>
      <button disabled={busy} className="admin-primary">Request leave</button>
    </form>}
    <p className={s.muted}>Each day is reviewed separately. Partial paid leave covers only unworked hours on scheduled days.</p>
    {error&&<Feedback tone="error">{error}</Feedback>}{notice&&<Feedback tone="success">{notice}</Feedback>}
    <MoreRows items={pending} label="requests">{row}</MoreRows>
    {!rows.length?<p>No leave requests yet.</p>:<details><summary className={s.heading}><History/>Decision history <span className={s.badge}>{rows.length-pending.length}</span><ChevronDown size={16}/></summary><MoreRows items={rows.filter(i=>i.status!=='PENDING')} label="decisions">{row}</MoreRows></details>}
  </details>
}
