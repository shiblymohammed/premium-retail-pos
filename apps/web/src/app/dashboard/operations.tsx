'use client';

import { useEffect, useState } from 'react';
import { getData, API_BASE } from './data';
import styles from './operations.module.css';

async function save(token: string, path: string, body: unknown) {
  const response = await fetch(API_BASE + path, {
    method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error((await response.json().catch(() => null))?.message || 'Unable to save changes.');
}

type Person = { id:string; name:string; locationId:string; self:boolean; days:string[] };
type Week = { dates:string[]; today:string; people:Person[]; locations:{id:string; name:string}[] };
const dayLabel = (date:string) => new Date(date).toLocaleDateString('en-GB', { weekday:'short', day:'numeric', month:'short', timeZone:'UTC' });

export function Roster({token, managed=false}: {token:string; managed?:boolean}) {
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
  return <section className={styles.panel}>
    <div className={styles.row}>
      <strong>{managed ? 'Duty roster' : 'My duty days'}</strong>
      <div className={styles.tools}>
        <button disabled={busy || offset <= -999} onClick={() => setOffset(offset-1)}>← Previous</button>
        <button disabled={busy || !offset} onClick={() => setOffset(0)}>This week</button>
        <button disabled={busy || offset >= 999} onClick={() => setOffset(offset+1)}>Next →</button>
      </div>
    </div>
    {error && <p role="alert">{error}</p>}
    {week && <>
      <small>{dayLabel(week.dates[0])} – {dayLabel(week.dates[6])} {week.dates[6].slice(0,4)}</small>
      {own && <p>{managed && 'My duty days · '}{own.days.length ? [...own.days].sort().map(dayLabel).join(' · ') : 'No duty assigned this week.'}</p>}
      {!managed && !own && <p>No active employee profile linked.</p>}
      {managed && <details open={week.people.length < 8}>
        <summary>Assign duty days</summary>
        <p>Select a day to assign it. Select it again to remove it. Changes save immediately.</p>
        {!week.locations.length && <p>No assigned workplace.</p>}
        {week.locations.map(location => {
          const staff = week.people.filter(p => !p.self && p.locationId === location.id);
          return <div key={location.id}>
            <strong>{location.name}</strong>
            {!staff.length && <p>No active staff at this location.</p>}
            {staff.map(p => <div className={styles.person} key={p.id}>
              <span>{p.name}</span>
              <div className={styles.days}>{week.dates.map(date => <button key={date}
                aria-label={p.name+' '+dayLabel(date)} aria-pressed={p.days.includes(date)}
                disabled={busy} onClick={() => void toggle(p,date)}>
                {p.days.includes(date) && '✓ '}{dayLabel(date)}
              </button>)}</div>
            </div>)}
          </div>;
        })}
      </details>}
    </>}
  </section>;
}

type Outlet = {id:string; name:string; company:{currency:string}; drawerDenominations:number[]; notifyDrawerManager:boolean};

export function DrawerSettings({token}: {token:string}) {
  const [stores, setStores] = useState<Outlet[]>();
  const [store, setStore] = useState<Outlet>();
  const [value, setValue] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    getData<Outlet[]>('/pos/drawer-settings', token, controller.signal).then(result => {
      if (!controller.signal.aborted) { setStores(result); setStore(result[0]); }
    }).catch(() => { if (!controller.signal.aborted) setMessage('Could not load drawer settings.'); });
    return () => controller.abort();
  }, [token]);
  function edit(changes:Partial<Outlet>) {
    if (store) setStore({...store,...changes});
    setMessage('');
  }
  async function submit() {
    if (!store || !stores || busy) return;
    const {id, drawerDenominations, notifyDrawerManager} = store;
    setBusy(true); setMessage('');
    try {
      await save(token, '/pos/drawer-settings', {locationId:id, drawerDenominations, notifyDrawerManager});
      setStores(stores.map(item => item.id === id ? store : item)); setMessage('Saved for '+store.name);
    } catch (e) { setMessage(e instanceof Error ? e.message : 'Could not save settings.'); }
    finally { setBusy(false); }
  }
  const cents = Math.round(Number(value)*100);
  return <details className={styles.panel}>
    <summary>Cash drawer settings</summary>
    {stores?.length === 0 && <p>No active retail outlets.</p>}
    {store && <fieldset disabled={busy}>
      <label>Outlet <select value={store.id} onChange={e => {
        setStore(stores?.find(item => item.id === e.target.value)); setValue(''); setMessage('');
      }}>{stores?.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
      <p>Superadmins always receive cash and card mismatch alerts.</p>
      <label><input type="checkbox" checked={store.notifyDrawerManager} onChange={e => edit({notifyDrawerManager:e.target.checked})}/> Also notify this outlet’s managers</label>
      <p>Notes and coins ({store.company.currency}) · Select a value to remove it.</p>
      <div className={styles.tools}>
        {store.drawerDenominations.map(n => <button key={n} disabled={store.drawerDenominations.length === 1}
          aria-label={'Remove '+n/100} onClick={() => edit({drawerDenominations:store.drawerDenominations.filter(d => d !== n)})}>{n/100} ×</button>)}
      </div>
      <div className={styles.tools}>
        <input type="number" min="0.01" step="0.01" max="1000000" aria-label="New denomination" placeholder="New value" value={value} onChange={e => setValue(e.target.value)}/>
        <button disabled={!cents || cents < 1 || cents > 100000000 || Math.abs(cents-Number(value)*100)>0.000001 || store.drawerDenominations.includes(cents) || store.drawerDenominations.length >= 40}
          onClick={() => { edit({drawerDenominations:[...store.drawerDenominations,cents].sort((a,b) => a-b)}); setValue(''); }}>Add value</button>
        <button className="admin-primary" onClick={() => void submit()}>Save settings</button>
      </div>
    </fieldset>}
    <span role="status">{message}</span>
  </details>;
}
