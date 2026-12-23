'use client';

import { useEffect, useState } from 'react';
import { getData, API_BASE } from './data';
import styles from './operations.module.css';

export async function save(token: string, path: string, body: unknown) {
  const response = await fetch(API_BASE + path, {
    method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error((await response.json().catch(() => null))?.message || 'Unable to save changes.');
}

type Outlet = {id:string; name:string; company:{currency:string}; drawerDenominations:number[]; notifyDrawerManager:boolean};

export function DrawerSettings({token}: {token:string}) {
  const [stores, setStores] = useState<Outlet[]>();
  const [store, setStore] = useState<Outlet>();
  const [value, setValue] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const dirty=!!(busy || value || (store && !stores?.includes(store)));
  useEffect(() => {
    if(dirty) return;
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
  return <details className={styles.panel} data-update-blocked={dirty}>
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
