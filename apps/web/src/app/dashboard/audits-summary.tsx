import { useLiveRefresh } from '@/lib/live-updates';
import { useEffect, useState } from 'react';
import { stockQuantity } from '@/lib/stock-quantity';
import Link from 'next/link';
import { read } from './data';
import styles from '../audits/audits.module.css';

const metrics = [
  ['missing','Missing stock','#ce4925'],
  ['excess','Excess stock','#198766'],
  ['transfers','Transfer discrepancies','#8560c8'],
] as const;
type Row = {id:string;name:string;missing:number;excess:number;transfers:number;checked:number;matched:number;
  differences:{sku:string;name:string;quantity:number;size:number|null;unit:string;date:string}[]};

export function AuditCharts({token,detailed=false}:{token:string;detailed?:boolean}) {
  const [revision,setRevision]=useState(0);
  useLiveRefresh(['audits','transfers'],()=>setRevision(n=>n+1),!!detailed);
  const [rows,setRows] = useState<Row[] | null>();
  useEffect(() => {
    const controller = new AbortController();
    read<Row[]>('/audits/summary',token,controller.signal).then(data=>{
      if (!controller.signal.aborted) setRows(data);
    });
    return () => controller.abort();
  },[token,revision]);
  const rate=(r:Row)=>r.checked?r.matched/r.checked:2;
  const ranked=[...(rows??[])].sort((a,b)=>rate(a)-rate(b));
  return <section className={styles.card}>
    <div className={styles.row}>
      <div><h2>Stock differences by location</h2><p>Last 30 days · Missing and excess count product lines. Transfers count affected shipments by sender.</p></div>
      {!detailed && <Link href="/audits">Review counts →</Link>}
    </div>
    {!rows?.length ? <p>{rows===null?'Could not load stock differences.':rows?'No active locations.':'Loading…'}</p> :
      <>
      <div><b>Stock accuracy · Lowest first</b><p>Share of counted product lines matching the system before adjustments. Repeated counts contribute separately.</p>
      {ranked.map(r=><div className={styles.bar} key={r.id}>
        <span>{r.name} · {r.checked?r.matched+' of '+r.checked+' matched':'No counts'}</span>
        <div><i style={{background:'#198766',width:(r.checked?rate(r)*100:0)+'%'}}/></div>
        <strong>{r.checked?Number((100*rate(r)).toFixed(1))+'%':'—'}</strong>
      </div>)}</div>
      <div className={styles.charts}>{metrics.map(([key,label,color])=>{
        const max=Math.max(1,...rows.map(r=>r[key]));
        return <div key={key}><b>{label}</b>{rows.map(r=>
          <div key={r.id} className={styles.bar}><span>{r.name}</span><div><i style={{background:color,width:r[key]/max*100+'%'}}/></div><strong>{r[key]}</strong></div>
        )}</div>;
      })}</div>
      {detailed && <div><h2>Products by location</h2>{ranked.map(r=><details key={r.id}>
        <summary>{r.name} · {r.checked?r.missing+r.excess+' differences':'No counts'}</summary>
        {r.checked>0 && !r.differences.length && <p>All counted products matched.</p>}
        {r.differences?.map((d,i)=><div className={styles.pair} key={i}>
          <b>{d.name} · {d.sku}</b><span>{new Date(d.date).toLocaleDateString()}</span>
          <strong className={d.quantity<0?styles.loss:styles.gain}>{d.quantity<0?'Missing':'Excess'} · {stockQuantity(Math.abs(d.quantity),d.unit,d.size)}</strong>
        </div>)}
      </details>)}</div>}
      </>}
  </section>;
}
