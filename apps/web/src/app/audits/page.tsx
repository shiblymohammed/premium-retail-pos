'use client';

import { useSessionRenewal, useLiveRefresh } from '@/lib/live-updates';
import { useEffect, useRef, useState } from 'react';
import { ArrowRight, ClipboardCheck, Play, RefreshCw, Scale } from 'lucide-react';
import { getStoredSession, type AuthSession } from '@/lib/auth';
import { StockAmount } from '@/components/ui/stock-amount';
import { stockQuantity } from '@/lib/stock-quantity';
import { API_BASE, getData } from '../dashboard/data';
import { ConfirmAction } from '@/components/ui/confirm-action';
import { AuditCharts } from '../dashboard/audits-summary';
import s from './audits.module.css';

type Site = { id: string; name: string; companyId: string };
type Item = {
  id: string; variantId: string; expectedQtyBase: number; countedQtyBase: number | null;
  varianceBase: number | null; notes: string | null; adjustmentApproved: boolean;
  cartonSize: number | null; unitLabel: string | null;
  variant: { sku: string; name: string; product: { name: string; baseUnit: string } };
};
type Sheet = {
  id: string; roundId: string | null; location: Site; countItems: Item[]; startedAt: string;
  completedAt?:string; _count?:{countItems:number}; status: string; pauseSales: boolean; pauseMovements: boolean; resolutionReason?: string;
};
type Desk = { locations: Site[]; sessions: Sheet[]; history: Sheet[] };
type Entry = { value: string; cartons: boolean; reason: string };
type Send = (route: string, body: object, success: string) => Promise<void>;
const unit = (i: Item) => i.unitLabel || i.variant.product.baseUnit;
const qty = (i: Item, value: number) => stockQuantity(value, unit(i), i.cartonSize);
const amount = (i: Item, value: number) => <StockAmount value={value} unit={unit(i)} size={i.cartonSize} />;
const restrictions = (row: Sheet) => [row.pauseSales && 'Sales', row.pauseMovements && 'Other stock movements'].filter(Boolean).join(' and ') || 'None';
const time = (row: Sheet) => new Date(row.startedAt).toLocaleString();
function packets(i: Item, entry?: Entry) {
  if (!entry?.value.trim()) return null;
  const n = Number(entry.value) * (entry.cartons ? i.cartonSize || 1 : 1);
  return n >= 0 && n <= 2147483647 && Math.abs(n - Math.round(n)) < 1e-8 ? Math.round(n) : null;
}

export default function Audits() {
  const [auth, setAuth] = useState<AuthSession | null>(null);
  useSessionRenewal(setAuth);
  const [drafts,setDrafts] = useState<Record<string,Record<string,Entry>>>({});
  const [desk, setDesk] = useState<Desk>();
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [setup, setSetup] = useState(false);
  const [selected, setSelected] = useState('');
  const [tab,setTab] = useState('current');
  const [revision,setRevision]=useState(0);
  const [site,setSite] = useState('');
  const admin = auth?.user.role === 'SUPER_ADMIN';
  const request=useRef(0);
  const editing=useRef(false);
  const hasDraft=!!desk?.sessions.some(row=>row.status==='ACTIVE' && drafts[row.id]);
  const [reviewEdited,setReviewEdited]=useState(false);
  const blocked=busy || setup || hasDraft || reviewEdited;
  useEffect(()=>{editing.current=blocked;},[blocked]);
  useLiveRefresh(['audits','transfers'],()=>{
    const token=getStoredSession()?.accessToken;
    if(token) void load(token,true);
  },blocked);
  async function load(token: string,background=false) {
    const sequence=++request.current;
    setError('');
    try {
      const next=await getData<Desk>('/audits/desk',token);
      if(sequence!==request.current || (background && editing.current)) return;
      setDesk(next);
      setRevision(n=>n+1);
    }
    catch (e) { setError((e as Error).message); }
  }
  useEffect(() => {
    const user = getStoredSession();
    setAuth(user);
    setSelected(new URLSearchParams(window.location.search).get('sessionId') || '');
    if (user) void load(user.accessToken);
  }, []);
  const send: Send = async (route, body, success) => {
    if (!auth || busy) return;
    setBusy(true); setError(''); setMessage('');
    try {
      const response = await fetch(API_BASE+'/audits/'+route, { method: 'POST',
        headers: { Authorization: 'Bearer '+auth.accessToken, 'Content-Type':'application/json' }, body: JSON.stringify(body) });
      if (!response.ok) throw new Error((await response.json()).message || 'Could not save this audit.');
      setMessage(success); setSetup(false); setReviewEdited(false);
      await load(auth.accessToken);
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); document.getElementById('audit-top')?.scrollIntoView({block:'start'}); }
  };
  const rows = desk?.sessions || [];
  const current = rows.find(row => row.id === selected) || rows[0];
  const available = desk?.locations.filter(l => !rows.some(row => row.location.id === l.id)) || [];
  const pending = rows.filter(r => r.status === 'SUBMITTED');
  const differences = pending.flatMap(row => row.countItems.filter(i => i.varianceBase).map(item => ({row,item})));
  const pairs = differences.filter(d => d.item.varianceBase! > 0).flatMap(a =>
    differences.filter(b => a.row.roundId && a.row.roundId === b.row.roundId && a.row.location.companyId === b.row.location.companyId &&
      a.item.variantId === b.item.variantId && a.item.varianceBase === -b.item.varianceBase!).map(b => ({a,b})));
  return <main className={s.page} id="audit-top">
    <header className={s.row}><div><h1>Stock counts</h1><p>{admin ? 'Start an audit and review each location before changing stock.' : 'Compare available stock with the products physically on hand.'}</p></div>
      <div className={s.actions}><button disabled={busy} onClick={() => auth && load(auth.accessToken)}><RefreshCw size={15}/> Refresh</button>
      {admin && <button className={s.primary} disabled={busy || !available.length} onClick={() => { setSetup(!setup); setTab('current'); }}><Play size={15}/>{setup ? 'Cancel setup' : 'Start audit'}</button>}</div>
    </header>
    {error && <div role="alert" className={s.error}>{error}</div>}
    {message && <div role="status" className={s.success}>{message}</div>}
    {!desk && !error && <p>Loading counts…</p>}
    {desk && <fieldset className={s.work} disabled={busy}>
      {admin && setup && tab==='current' && <Setup locations={available} send={send}/>}
      <div className={s.tabs}><button aria-pressed={tab==='current'} onClick={() => setTab('current')}>Current · {rows.length}</button>
        {admin && <button aria-pressed={tab==='analytics'} onClick={()=>setTab('analytics')}>Analytics</button>}
        <button aria-pressed={tab==='history'} onClick={()=>setTab('history')}>History</button></div>
      {tab==='analytics' && admin ? <AuditCharts token={auth.accessToken} detailed key={revision}/> :
       tab==='history' ? <section className={s.card}>
        <div className={s.row}><div><h2>Count history</h2><p>Latest 30 decisions · Expand a location to review differences.</p></div>
          <select aria-label="History location" value={site} onChange={e=>setSite(e.target.value)}>
            <option value="">All locations</option>
            {[...new Map(desk.history.map(r=>[r.location.id,r.location.name]))].map(([id,name])=><option key={id} value={id}>{name}</option>)}
          </select></div>
        {!desk.history.length && <p>No completed audits yet.</p>}
        {desk.history.filter(r=>!site||site===r.location.id).map(row => {
          const adjusted=row.countItems.filter(i=>i.adjustmentApproved).length;
          const cancelled=row.status==='ABORTED';
          return <details key={row.id}><summary>
            <strong>{row.location.name} · {cancelled?'Stopped':'Reviewed'}</strong> · {new Date(row.completedAt||row.startedAt).toLocaleString()}
            <p>{row._count?.countItems} products · {row.countItems.length} differences · {adjusted} adjusted · {row.countItems.length-adjusted} unchanged</p>
          </summary>
          <p>Started {time(row)} · Decision reason · {row.resolutionReason||'No reason recorded'}</p>
          {!row.countItems.length && <p>{cancelled?'No differences recorded.':'All counted products matched.'}</p>}
          {row.countItems.map(i=><div key={i.id} className={s.record}>
            <div><b>{i.variant.product.name} · {i.variant.sku}</b><p>{i.notes}</p></div>
            <div>System{amount(i,i.expectedQtyBase)}</div><div>Physical{amount(i,i.countedQtyBase!)}</div>
            <div className={i.varianceBase!<0?s.loss:s.gain}>{i.varianceBase!<0?'Missing':'Excess'}{amount(i,Math.abs(i.varianceBase!))}</div>
            <b>{i.adjustmentApproved?'Adjusted':'Unchanged'}</b>
          </div>)}</details>;
        })}
      </section> : <>
        {admin && pairs.length > 0 && <section className={s.card}><h2><Scale size={19}/> Possible matches</h2><p>Equal differences for the same SKU in this audit. Verify the cause first. Suggestions only notify the manager.</p>
          {pairs.map(({a,b}) => <div key={a.item.id+b.item.id} className={s.pair}>
            <div><b>{a.item.variant.product.name} · {a.item.variant.sku}</b><p>{a.row.location.name} (excess) → {b.row.location.name} (missing)</p></div>
            {amount(a.item,a.item.varianceBase!)}
            <button onClick={() => send('suggest',{excessId:a.item.id,missingId:b.item.id}, 'Transfer suggested to '+a.row.location.name+'. No stock moved.')}>Suggest transfer <ArrowRight size={15}/></button>
          </div>)}</section>}
        {!current ? <section className={s.empty}><ClipboardCheck size={34}/><h2>No open counts</h2><p>{admin ? 'Start an audit for one or more locations.' : 'Your count sheet will appear when the superadmin starts an audit.'}</p></section> :
          <><div className={s.sites}>{rows.map(row => <button key={row.id} aria-pressed={row.id===current.id} onClick={() => setSelected(row.id)}>
            <strong>{row.location.name}</strong><span>{row.status==='ACTIVE' ? 'Counting' : 'In review · '+row.countItems.filter(i=>i.varianceBase).length+' differences'}</span>
          </button>)}</div>
          <CountSheet onReviewEdit={setReviewEdited} key={current.id+current.status} row={current} admin={admin} send={send}
            entries={drafts[current.id] || {}} save={(id,entry)=>setDrafts(prev=>({...prev,[current.id]:{...prev[current.id],[id]:entry}}))}/></>}
      </>}
    </fieldset>}
  </main>;
}

function Setup({locations,send}:{locations: Site[];send:Send}) {
  const [ids,setIds] = useState(locations.map(l=>l.id));
  const [sales,setSales] = useState(false);
  const [moves,setMoves] = useState(false);
  return <section className={s.card}><div className={s.row}><h2>Choose locations</h2><button onClick={()=>setIds(ids.length===locations.length ? [] : locations.map(l=>l.id))}>{ids.length===locations.length?'Clear all':'Select all'}</button></div>
    <div className={s.actions}>{locations.map(l=><label key={l.id}><input type="checkbox" checked={ids.includes(l.id)} onChange={e=>setIds(e.target.checked?[...ids,l.id]:ids.filter(id=>id!==l.id))}/>{l.name}</label>)}</div>
    <h3>While each location counts</h3>
    <div className={s.actions}><label><input type="checkbox" checked={sales} onChange={e=>setSales(e.target.checked)}/>Pause sales</label>
      <label><input type="checkbox" checked={moves} onChange={e=>setMoves(e.target.checked)}/>Pause other stock movements, including transfers and returns</label></div>
    <p>Pauses end at submission or cancellation. Stock changes during counting require a recount.</p>
    <button className={s.primary} disabled={!ids.length} onClick={()=>send('start',{locationIds:ids,pauseSales:sales,pauseMovements:moves},'Audit started. Assigned teams have been notified.')}>Begin audit · {ids.length} locations</button>
  </section>;
}

function CountSheet({row,admin,send,entries,save,onReviewEdit}:{onReviewEdit:(dirty:boolean)=>void;row:Sheet;admin:boolean;send:Send;entries:Record<string,Entry>;save:(id:string,entry:Entry)=>void}) {
  const active = row.status === 'ACTIVE';
  const [confirming,setConfirming]=useState(false);
  const differences=row.countItems.filter(i=>i.varianceBase);
  const [adjust,setAdjust] = useState<string[]>([]);
  const [reason,setReason] = useState('');
  const [action,setAction] = useState(active?'recount':'approve');
  const [filter,setFilter] = useState('');
  const [only,setOnly] = useState(!active && row.countItems.some(i=>i.varianceBase));
  const items = row.countItems.map(i=>({id:i.id,quantity:packets(i,entries[i.id]),reason:entries[i.id]?.reason || ''}));
  const complete = items.filter((v,index)=>v.quantity!==null && (v.quantity===row.countItems[index].expectedQtyBase || v.reason.trim())).length;
  const route='sessions/'+row.id+'/';
  const shown=row.countItems.filter(i=>(!only || i.varianceBase) && [i.variant.product.name,i.variant.sku,i.variant.name].join(' ').toLowerCase().includes(filter.trim().toLowerCase()));
  const reviewing=!!(reason || adjust.length || confirming || action!==(active?'recount':'approve'));
  useEffect(()=>{
    onReviewEdit(reviewing);
    return ()=>onReviewEdit(false);
  },[reviewing,onReviewEdit]);
  return <section className={s.card}>
    <div className={s.row}><div><h2>{row.location.name}</h2><p>Started {time(row)} · {active ? 'Paused activities · '+restrictions(row) : 'Submitted for review · trading open'}</p></div>
      <div className={s.actions}><input type="search" aria-label="Search products" placeholder="Search product or SKU" value={filter} onChange={e=>setFilter(e.target.value)}/>
      {!active && <label><input type="checkbox" checked={only} onChange={e=>setOnly(e.target.checked)}/>Differences only</label>}</div>
    </div>
    {admin && action==='approve' && differences.length>0 && <div className={s.row}>
      <strong>{adjust.length} of {differences.length} differences selected · All products at {row.location.name}</strong>
      <button onClick={()=>setAdjust(adjust.length===differences.length?[]:differences.map(i=>i.id))}>
        {adjust.length===differences.length?'Clear selection':'Select all differences'}</button>
    </div>}
    <div className={s.table}>
      <div className={s.head}><span>Product</span><span>System</span><span>Physical count</span><span>Difference</span><span>Reason</span></div>
      {!shown.length && <p>No matching items.</p>}
      {shown.map(i=>{
        const entry=entries[i.id] || {value:'',cartons:(i.cartonSize || 0)>1,reason:''};
        const change=(patch:Partial<Entry>)=>save(i.id,{...entry,...patch});
        const count=active?packets(i,entry):i.countedQtyBase;
        const delta=count===null?null:count-i.expectedQtyBase;
        const sku=i.variant.sku;
        return <div className={s.line} key={i.id}>
          <div><strong>{i.variant.product.name}</strong><p>{sku} · {i.variant.name}</p></div>
          <div><small>System</small>{amount(i,i.expectedQtyBase)}</div>
          <div><small>Physical count</small>{active ? <>
            <div className={s.input}><input type="number" min="0" step={entry.cartons?'any':1} placeholder="Count" aria-label={'Count '+sku} value={entry.value} onChange={e=>change({value:e.target.value})}/>
              <select aria-label={'Unit '+sku} value={entry.cartons?'c':'u'} onChange={e=>{
                const cartons=e.target.value==='c';
                change({cartons,value:count===null?'':String(cartons?count/i.cartonSize!:count)});
              }}>{(i.cartonSize||0)>1 && <option value="c">Cartons</option>}<option value="u">{unit(i)}</option></select></div>
            {count!==null ? <p>{qty(i,count)}</p> : entry.value && <p className={s.loss}>Enter whole individual units</p>}</> : amount(i,count??0)}</div>
          <div className={delta && delta<0?s.loss:s.gain}>{delta===null?'—':delta===0?'Match':<><b>{delta<0?'Missing':'Excess'}</b><br/>{amount(i,Math.abs(delta))}</>}</div>
          <div>{active ? <input aria-label={'Reason '+sku} maxLength={500} value={entry.reason} placeholder={delta?'Reason required':'Optional note'} onChange={e=>change({reason:e.target.value})}/> :
            <>{i.notes || '—'}{admin && !!delta && action==='approve' && <label><input type="checkbox" checked={adjust.includes(i.id)} onChange={e=>setAdjust(e.target.checked?[...adjust,i.id]:adjust.filter(id=>id!==i.id))}/>Adjust stock</label>}</>}</div>
        </div>;
      })}
    </div>
    {active && <div className={s.row}><div><b>{complete} of {items.length} ready</b><p>Enter every count, including zero. Submitting leaves stock unchanged.</p></div>
      <button className={s.primary} disabled={!items.length || complete!==items.length} onClick={()=>send(route+'submit',{items},'Submitted for superadmin review.')}>Submit counts</button></div>}
    {admin && <div className={s.decision}><h3>Superadmin decision · {row.location.name}</h3>
      <div className={s.actions}><select aria-label="Decision" value={action} onChange={e=>setAction(e.target.value)}>
        {!active && <option value="approve">Finish review</option>}<option value="recount">Request recount</option><option value="abort">Cancel count</option>
      </select><input aria-label="Decision reason" value={reason} onChange={e=>setReason(e.target.value)} maxLength={500} placeholder="Decision reason"/>
      <button className={s.primary} disabled={!reason.trim()} onClick={()=>setConfirming(true)}>{action==='approve' ? adjust.length?'Adjust '+adjust.length+' and close':'Close without changes':action==='recount'?'Restart count':'Cancel count'}</button></div>
      {confirming && <ConfirmAction title={row.location.name+' · '+(action==='approve'?'Finish review':action==='recount'?'Restart count':'Cancel count')}
        confirmLabel={action==='approve'?(adjust.length?'Adjust '+adjust.length+' and close':'Close without changes'):action==='recount'?'Restart count':'Cancel count'}
        onCancel={()=>setConfirming(false)} onConfirm={()=>{
          setConfirming(false);
          void send(route+'review',{action,reason,adjustIds:action==='approve'?adjust:[],version:row.status},'Decision recorded for '+row.location.name+'.');
        }}>
        {action==='approve'?<>
          <p>{adjust.length} adjustments · {differences.length-adjust.length} differences left unchanged. This closes the count.</p>
          <div className={s.preview}>{differences.filter(i=>adjust.includes(i.id)).map(i=><p key={i.id}><b>{i.variant.product.name} · {i.variant.sku}</b><br/>{qty(i,i.expectedQtyBase)} → {qty(i,i.countedQtyBase!)}</p>)}</div>
        </>:<p>{action==='recount'?'Restart with the same pauses?':'End this count and release all pauses?'} Stock remains unchanged.</p>}
        <p>Reason · {reason}</p>
      </ConfirmAction>}
      <p>{action==='approve'?'Only checked products change. Unchecked products keep their current stock.':'No stock adjustment. '+(action==='recount'?'A fresh count will replace this sheet. Paused activities · '+restrictions(row):'All audit pauses will end.')}</p>
    </div>}
  </section>;
}
