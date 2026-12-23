import {useEffect,useState} from 'react';
import {CalendarDays} from 'lucide-react';
import {Feedback} from '@/components/ui/feedback';
import {staffRequest} from '../staff-records/records-api';
import s from '../staff-records/records.module.css';

type Leave={id:string;day:string;reason:string;status:string;locationId:string;employee:{firstName:string;lastName:string;employeeCode:string;location:{name:string}}};
export function LeavePanel({team=false,locationId,onChange}:{team?:boolean;locationId?:string;onChange?:()=>void}){
  const [items,setItems]=useState<Leave[]>([]);
  const [version,refresh]=useState(0);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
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
      form?.reset();refresh(n=>n+1);onChange?.();setNotice(team?'Leave decision recorded.':'Request sent for review.');
    }catch(e){setError((e as Error).message)}finally{setBusy(false)}
  }
  const rows=items.filter(i=>!locationId||i.locationId===locationId);
  const pending=rows.filter(i=>i.status==='PENDING');
  function row(i:Leave){
    return <article className={s.period} key={i.id}>
      <div className={s.top}><strong>{i.day.slice(0,10)} {team&&' · '+i.employee.firstName+' '+i.employee.lastName+' · '+i.employee.employeeCode+' · '+i.employee.location.name}</strong>
      <span className={s.muted}>{i.status}</span></div>
      <p>{i.reason}</p>
      {team&&i.status==='PENDING'&&<form className={s.fields} onSubmit={e=>{e.preventDefault();void submit(i.id+'/decision',{status:new FormData(e.currentTarget).get('decision')})}}>
        <label>Decision<select required name="decision" defaultValue=""><option value="" disabled>Choose decision</option>
          <option value="PAID">Approve paid leave</option><option value="UNPAID">Approve unpaid leave</option><option value="REJECTED">Reject request</option></select></label>
        <button className="admin-primary" disabled={busy}>Confirm decision</button>
      </form>}
    </article>
  }
  return <details className={s.panel+' '+s.leave}>
    <summary><CalendarDays size={18}/>{team?'Leave requests':'My leave'} · {pending.length} pending</summary>
    {!team&&<form className={s.filters} onSubmit={e=>{e.preventDefault();void submit('request',Object.fromEntries(new FormData(e.currentTarget)),e.currentTarget)}}>
      <label>From<input required type="date" name="from"/></label><label>Through<input required type="date" name="to"/></label>
      <label>Reason<input name="reason" required maxLength={300} placeholder="Reason for leave"/></label>
      <button disabled={busy} className="admin-primary">Request leave</button>
    </form>}
    <p className={s.muted}>Each day is reviewed separately. Paid leave hours apply to rostered days without a clock-in.</p>
    {error&&<Feedback tone="error">{error}</Feedback>}{notice&&<Feedback tone="success">{notice}</Feedback>}
    {pending.map(row)}
    {!rows.length?<p>No leave requests yet.</p>:<details><summary>Decision history ({rows.length-pending.length})</summary>{rows.filter(i=>i.status!=='PENDING').map(row)}</details>}
  </details>
}
