'use client';
import {useLiveRefresh,useSessionRenewal} from '@/lib/live-updates';
import {LeavePanel} from '../attendance/leave';

import { useEffect, useState } from 'react';
import { CalendarDays, ChevronLeft, ChevronRight, Check, Users } from 'lucide-react';
import { getStoredSession, type AuthSession } from '@/lib/auth';
import { getData } from '../dashboard/data';
import { save } from '../dashboard/operations';
import styles from './roster.module.css';

export default function DutyPage() {
  const [session,setSession] = useState<AuthSession|null>(null);
  useEffect(()=>setSession(getStoredSession()),[]);
  useSessionRenewal(setSession);
  if(!session) return <main className="app-page">Loading duty roster…</main>;
  return <Roster admin={session.user.role==='SUPER_ADMIN'} token={session.accessToken} managed={session.user.role.endsWith('_MANAGER')} />;
}


type Leave={status:string;duration:string;minutes:number|null};
type Person = {id:string;name:string;locationId:string;self:boolean;days:string[];role:string;by:Record<string,string>;leave:Record<string,Leave>};
type Week = {dates:string[];today:string;people:Person[];locations:{id:string;name:string}[];
  events:{id:string;targetId:string;action:string;reason:string;createdAt:string;actor:{email:string}}[]};
type Change={employeeId:string;locationId:string;date:string;assigned:boolean};
const roles:Record<string,string>={STORE_MANAGER:'Outlet manager',CENTRAL_MANAGER:'Central manager',SUB_WAREHOUSE_MANAGER:'Sub-warehouse manager',CASHIER:'Cashier',STAFF:'Staff',INVENTORY:'Inventory'};
const isManager=(p:Person)=>p.role.endsWith('_MANAGER');
function leaveLabel(l?:Leave){
  if(!l)return '';
  return (l.status==='PAID'?'Paid':'Unpaid')+' leave'+(l.duration==='HALF'?' · ½ day':l.duration==='HOURS'?' · '+Number(l.minutes)/60+'h':'');
}
const dayLabel = (date:string) => new Date(date).toLocaleDateString('en-GB', { weekday:'short', day:'numeric', month:'short', timeZone:'UTC' });


function Roster({token,managed,admin}:{token:string;managed:boolean;admin:boolean}){
  const [team,setTeam]=useState(admin||managed);
  const [tab,setTab]=useState('All duties');
  const [location,setLocation]=useState('');
  const [role,setRole]=useState('');
  const [query,setQuery]=useState('');
  const [offset,setOffset]=useState(0);
  const [version,refresh]=useState(0);
  const [week,setWeek]=useState<Week>();
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [notice,setNotice]=useState('');
  const [selection,select]=useState<Change[]|null>(null);
  const [copying,setCopying]=useState(false);
  const reload=()=>refresh(n=>n+1);
  useLiveRefresh(['team'],reload,busy||selection!==null);
  useEffect(()=>{
    const controller=new AbortController();
    getData<Week>('/pos/roster?week='+offset,token,controller.signal)
      .then(result=>{if(!controller.signal.aborted)setWeek(result)})
      .catch(()=>{if(!controller.signal.aborted)setError('Could not load duties. Refresh to try again.')});
    return ()=>controller.abort();
  },[offset,token,version]);

  const own=week?.people.find(p=>p.self);
  const locked=busy||selection!==null;
  const visible=week?.people.filter(p=>!p.self&&(!location||p.locationId===location)&&(!role||role===p.role)
    &&(tab==='All duties'||isManager(p)===(tab==='Manager duties'))&&p.name.toLowerCase().includes(query.toLowerCase().trim()))??[];
  const history=week?.events.filter(e=>visible.some(p=>p.locationId+':'+p.id===e.targetId))??[];
  function navigate(value:number){
    if(offset!==value)setWeek(undefined);
    setOffset(value);reload();setError('');setNotice('');
  }
  function cancel(){
    select(null);setCopying(false);setError('');setNotice('');
  }
  async function submit(changes:Change[]){
    if(busy||!changes.length)return;
    setBusy(true);setError('');setNotice('');
    try{
      if(changes.length===1)await save(token,'/pos/roster',changes[0]);
      else await save(token,'/pos/roster/batch',{changes});
      const updated=await getData<Week>('/pos/roster?week='+offset,token);
      setWeek(updated);cancel();setNotice('Roster saved');
    }catch(e){setError(e instanceof Error?e.message:'Could not save duties.');reload()}
    finally{setBusy(false)}
  }
  function toggle(p:Person,date:string){
    const change={employeeId:p.id,locationId:p.locationId,date,assigned:!p.days.includes(date)};
    if(!selection)return void submit([change]);
    const rest=selection.filter(c=>c.employeeId!==p.id||c.date!==date);
    if(rest.length<selection.length)select(rest);
    else if(!copying)select([...selection,change]);
  }
  async function copy(){
    if(!week)return;
    setBusy(true);setNotice('');setError('');
    try{
      const previous=await getData<Week>('/pos/roster?week='+(offset-1),token);
      const changes=visible.flatMap(p=>{
        const old=previous.people.find(row=>row.id===p.id&&row.locationId===p.locationId);
        return week.dates.flatMap((date,i)=>old?.days.includes(previous.dates[i])&&!p.days.includes(date)
          ? [{date,employeeId:p.id,locationId:p.locationId,assigned:true}]:[]);
      });
      if(!changes.length)setNotice('No missing duties to copy for the displayed people.');
      else {select(changes);setCopying(true)}
    }catch{setError('Could not read last week. Try again.')}
    finally{setBusy(false)}
  }
  const added=selection?.filter(c=>c.assigned).length??0;
  return <main className={'app-page '+styles.page}>
    <h1>Duty roster</h1>
    <p>{team?'Select a day to assign or remove duty. Single changes save immediately.':'Check your upcoming duty days by week.'}</p>
    {team?<LeavePanel key="team" team locationId={location||undefined} onChange={reload}/>:own&&<LeavePanel key="mine" onChange={reload}/>}
    <div className={styles.toolbar}>
      {admin&&<div className={styles.tabs}>{['All duties','Manager duties','Employee duties'].map(t=>
        <button key={t} disabled={locked} aria-pressed={tab===t} onClick={()=>{setTab(t);setRole('');setNotice('')}}>{t}</button>)}</div>}
      {managed&&<div className={styles.tabs}>
        <button disabled={locked} aria-pressed={team} onClick={()=>setTeam(true)}><Users size={17}/>Team roster</button>
        <button disabled={locked} aria-pressed={!team} onClick={()=>setTeam(false)}><CalendarDays size={17}/>My duty</button>
      </div>}
      <div className={styles.nav}>
        <button aria-label="Previous week" disabled={locked||offset<=-999} onClick={()=>navigate(offset-1)}><ChevronLeft size={18}/></button>
        <button disabled={locked} onClick={()=>navigate(0)}>This week</button>
        <button aria-label="Next week" disabled={locked||offset>=999} onClick={()=>navigate(offset+1)}><ChevronRight size={18}/></button>
      </div>
    </div>
    {error&&<p role="alert">{error}</p>}
    {!week&&!error&&<p role="status">Loading week…</p>}
    {week&&<section className={styles.card}>
      <div className={styles.heading}>
        <h2>{dayLabel(week.dates[0])} – {dayLabel(week.dates[6])} {week.dates[6].slice(0,4)}</h2>
        <span role="status">{busy?'Saving or loading…':team?notice||'✓ On duty':(own?.days.length??0)+' assigned days'}</span>
      </div>
      {team?<>

        <div className={styles.filters}>
          <select disabled={locked} aria-label="Roster location" value={location} onChange={e=>setLocation(e.target.value)}>
            <option value="">All locations</option>
            {week.locations.map(l=><option key={l.id} value={l.id}>{l.name}</option>)}
          </select>
          <select disabled={locked} aria-label="Role" value={role} onChange={e=>setRole(e.target.value)}>
            <option value="">All roles</option>
            {Object.entries(roles).filter(([r])=>r.endsWith('_MANAGER')?admin&&tab!=='Employee duties':tab!=='Manager duties')
              .map(([r,label])=><option key={r} value={r}>{label}</option>)}
          </select>
          <input type="search" aria-label="Find employee" placeholder="Name or staff code" disabled={locked} value={query} onChange={e=>setQuery(e.target.value)}/>
          {!selection&&<>
            <button disabled={busy||!visible.length} onClick={()=>{select([]);setNotice('')}}>Select days</button>
            <button disabled={busy||!visible.length||offset<=-999} onClick={()=>void copy()}>Copy last week</button>
          </>}
        </div>
        {selection&&<div className={styles.batch}>
          <div><strong>{copying?'Copy preview':'Selected changes'} · {added} to add · {selection.length-added} to remove</strong>
            <small>{selection.length>700?'Limit the selection to 700 changes.':copying?'Only missing duties are added. Tap a highlighted date to exclude it.':'Select dates to add or remove. Tap again to undo.'}</small></div>
          <button disabled={busy} onClick={cancel}>Cancel</button>
          <button className={styles.primary} disabled={busy||!selection.length||selection.length>700} onClick={()=>void submit(selection)}>Save changes</button>
        </div>}
        {!week.locations.length&&<p>No assigned workplace.</p>}
        {week.locations.filter(l=>!location||location===l.id).map(l=>{
          const staff=visible.filter(p=>p.locationId===l.id);
          const leads=week.people.filter(p=>p.locationId===l.id&&isManager(p));
          const gaps=admin?week.dates.filter(d=>!leads.some(p=>p.days.includes(d)&&p.leave[d]?.duration!=='FULL')):[];
          if(!staff.length&&(role||query))return null;
          return <section key={l.id}>
            <h3>{l.name} · {staff.length} shown</h3>
            {gaps.length>0&&<div className={styles.warning}>No manager on duty · {gaps.map(dayLabel).join(' / ')}</div>}
            {!staff.length&&<p>No matching active profiles at this location.</p>}
            {staff.map(p=><div key={p.id} className={styles.row}>
              <strong>{p.name}<small>{roles[p.role]} · {p.days.length} days</small></strong>
              <div className={styles.days}>{week.dates.map(date=>{
                const pending=selection?.find(c=>c.employeeId===p.id&&c.date===date);
                const leave=leaveLabel(p.leave[date]);
                const author=p.by[date]?'Assigned by '+p.by[date]:'';
                return <button key={date} aria-current={date===week.today?'date':undefined}
                  aria-label={[p.name,dayLabel(date),leave,author].filter(Boolean).join(' ')}
                  title={[leave,author].filter(Boolean).join(' · ')}
                  aria-pressed={p.days.includes(date)} data-pending={!!pending} disabled={busy||(copying&&!pending)}
                  onClick={()=>toggle(p,date)}>
                  <small>{dayLabel(date)}</small>
                  <b>{pending?(pending.assigned?'Add':'Remove'):p.days.includes(date)?<Check size={16}/>: '–'}</b>
                  {leave&&<span className={styles.leave}>{leave}</span>}
                </button>
              })}</div>
            </div>)}
          </section>
        })}
        {!visible.length&&(query||role)&&<p>No matching people. Change your filters.</p>}
        <details className={styles.history}>
          <summary>Recent duty changes · {history.length}</summary>
          <small>Latest 100 changes for this week, filtered to the people shown.</small>
          {history.map(e=><div key={e.id}>
            <strong>{visible.find(p=>p.locationId+':'+p.id===e.targetId)?.name}</strong>
            <span>{dayLabel(e.reason)} · {e.action==='DUTY_ASSIGNED'?'Assigned':'Removed'}</span>
            <span>{e.actor.email} · {new Date(e.createdAt).toLocaleString()}</span>
          </div>)}
        </details>
      </>:!own?<p>No active employee profile linked.</p>:<div className={styles.personal}>
        {week.dates.map(date=><div key={date} aria-current={date===week.today?'date':undefined} data-duty={own.days.includes(date)}>
          <strong>{dayLabel(date)}</strong>
          <span>{own.days.includes(date)?'✓ On duty':'Unassigned'}</span>
          {own.leave[date]&&<span className={styles.leave}>{leaveLabel(own.leave[date])}</span>}
        </div>)}
      </div>}
    </section>}
  </main>;
}
