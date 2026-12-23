'use client';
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
  if(!session) return <main className="app-page">Loading duty roster…</main>;
  return <Roster token={session.accessToken} managed={session.user.role.endsWith('_MANAGER')} />;
}

type Person = { id:string; name:string; locationId:string; self:boolean; days:string[] };
type Week = { dates:string[]; today:string; people:Person[]; locations:{id:string; name:string}[] };
const dayLabel = (date:string) => new Date(date).toLocaleDateString('en-GB', { weekday:'short', day:'numeric', month:'short', timeZone:'UTC' });

function Roster({token, managed=false}: {token:string; managed?:boolean}) {
  const [team,setTeam] = useState(managed);
  const [offset, setOffset] = useState(0);
  const [week, setWeek] = useState<Week>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    setError(''); setWeek(undefined);
    getData<Week>('/pos/roster?week='+offset, token, controller.signal)
      .then(result => { if (!controller.signal.aborted) setWeek(result); })
      .catch(() => { if (!controller.signal.aborted) setError('Could not load duty dates.'); });
    return () => controller.abort();
  }, [offset, token]);

  async function toggle(person:Person, date:string) {
    if (!week || busy) return;
    const assigned = !person.days.includes(date);
    setBusy(true); setError('');
    try {
      await save(token, '/pos/roster', { employeeId:person.id, locationId:person.locationId, date, assigned });
      setWeek({...week, people:week.people.map(p => p.id !== person.id ? p :
        {...p, days: assigned ? [...p.days, date] : p.days.filter(d => d !== date)})});
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not save duty.'); }
    finally { setBusy(false); }
  }
  const own = week?.people.find(p => p.self);
  return <main className={'app-page '+styles.page}>
    <h1>Duty roster</h1>
    <p>{team ? 'Select a day to assign or remove duty. Changes save immediately.' : 'Check your upcoming duty days by week.'}</p>
    {managed&&team?<LeavePanel key="team" team/>:own&&<LeavePanel key="mine"/>}
    <div className={styles.toolbar}>
      {managed && <div className={styles.tabs}>
        <button aria-pressed={team} onClick={()=>setTeam(true)}><Users size={17}/>Team roster</button>
        <button aria-pressed={!team} onClick={()=>setTeam(false)}><CalendarDays size={17}/>My duty</button>
      </div>}
      <div className={styles.nav}>
        <button aria-label="Previous week" disabled={busy || offset<=-999} onClick={()=>setOffset(offset-1)}><ChevronLeft size={18}/></button>
        <button disabled={busy} onClick={()=>setOffset(0)}>This week</button>
        <button aria-label="Next week" disabled={busy || offset>=999} onClick={()=>setOffset(offset+1)}><ChevronRight size={18}/></button>
      </div>
    </div>
    {error && <p role="alert">{error}</p>}
    {!week && !error && <p role="status">Loading week…</p>}
    {week && <section className={styles.card}>
      <div className={styles.heading}>
        <h2>{dayLabel(week.dates[0])} – {dayLabel(week.dates[6])} {week.dates[6].slice(0,4)}</h2>
        <span role="status">{busy ? 'Saving…' : team ? '✓ On duty' : (own?.days.length ?? 0)+' assigned days'}</span>
      </div>
      {team ? <>
        {!week.locations.length && <p>No assigned workplace.</p>}
        {week.locations.map(location=>{
          const staff=week.people.filter(p=>!p.self && p.locationId===location.id);
          return <section key={location.id}>
            <h3>{location.name} · {staff.length} staff</h3>
            {!staff.length && <p>No active staff at this location.</p>}
            {staff.map(p=><div key={p.id} className={styles.row}>
              <strong>{p.name}</strong>
              <div className={styles.days}>{week.dates.map(date=><button key={date}
                aria-current={date===week.today?'date':undefined}
                aria-label={p.name+' '+dayLabel(date)} aria-pressed={p.days.includes(date)}
                disabled={busy} onClick={()=>void toggle(p,date)}>
                <small>{dayLabel(date).split(',')[0]}</small>
                <b>{p.days.includes(date) && <Check size={14}/>} {Number(date.slice(-2))}</b>
              </button>)}</div>
            </div>)}
          </section>;
        })}
      </> : !own ? <p>No active employee profile linked.</p> : <div className={styles.personal}>
        {week.dates.map(date=><div key={date} aria-current={date===week.today?'date':undefined} data-duty={own.days.includes(date)}>
          <strong>{dayLabel(date)}</strong>
          <span>{own.days.includes(date)?'✓ On duty':'Unassigned'}</span>
        </div>)}
      </div>}
    </section>}
  </main>;
}
