import { useEffect, useState } from 'react';
import Link from 'next/link';
import { read } from './data';
import styles from '../audits/audits.module.css';

const metrics = [
  ['missing','Missing stock','#ce4925'],
  ['excess','Excess stock','#198766'],
  ['transfers','Transfer discrepancies','#8560c8'],
] as const;
type Row = {id:string;name:string;missing:number;excess:number;transfers:number};

export function AuditCharts({token}:{token:string}) {
  const [rows,setRows] = useState<Row[] | null>();
  useEffect(() => {
    const controller = new AbortController();
    read<Row[]>('/audits/summary',token,controller.signal).then(data=>{
      if (!controller.signal.aborted) setRows(data);
    });
    return () => controller.abort();
  },[token]);
  return <section className={styles.card}>
    <div className={styles.row}>
      <div><h2>Stock differences by location</h2><p>Last 30 days · Missing and excess count product lines. Transfers count affected shipments by sender.</p></div>
      <Link href="/audits">Review counts →</Link>
    </div>
    {!rows?.length ? <p>{rows===null?'Could not load stock differences.':rows?'No active locations.':'Loading…'}</p> :
      <div className={styles.charts}>{metrics.map(([key,label,color])=>{
        const max=Math.max(1,...rows.map(r=>r[key]));
        return <div key={key}><b>{label}</b>{rows.map(r=>
          <div key={r.id} className={styles.bar}><span>{r.name}</span><div><i style={{background:color,width:r[key]/max*100+'%'}}/></div><strong>{r[key]}</strong></div>
        )}</div>;
      })}</div>}
  </section>;
}
